// The test map against the run (ADR 0282): the stale map recorded on a check's end,
// whether a survey's check needs a run, whether a survey's map agrees with one, and the map stale
// by its manifests before a run or by what a passing run's reports say. Through injected git, test
// maps, report paths and module reports: no process, no file.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { CheckRunnerOptions } from '../../src/checks/check-runner.ts';
import {
  agreed,
  createStaleMap,
  surveyNeedsNoRun,
  withStale,
} from '../../src/checks/map-agreement.ts';
import type { ModuleReports } from '../../src/checks/module-reports.ts';
import type { EffectiveModule, ManifestFreshness, MapRead } from '../../src/checks/test-map.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, ScheduleRoute, WorktreeRef } from '../../src/schemas/events.ts';
import type { TestMapModule } from '../../src/schemas/test-map.ts';
import type { Git } from '../../src/workspace/git.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const batchId = '12-1';
const at = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-10-31T12:30:00.000Z';
const base = 'a'.repeat(40);
const tip = 'c'.repeat(40);
const tree = join('/work', 'acme.api', 'attempts', '12-1', 'green', '1');
const worktree: WorktreeRef = {
  repo: 'acme/api',
  path: tree,
  branch: 'foedrum/12-1/green/1',
  commit: tip,
};
const branch = 'refs/heads/foedrum/12-1/green/1';
const succeeded: AttemptEnd = { ending: { kind: 'succeeded', output: null } };

describe('withStale: the test map a check step found stale, recorded on its end', () => {
  it('leaves an end as it is when nothing is stale', () => {
    assert.equal(withStale(succeeded, 'acme/api', 'repo', []), succeeded);
  });

  it('records the repository, where the map is kept and the stale paths, beside what the end holds', () => {
    const end = withStale(succeeded, 'acme/api', 'brewery', ['a/A.csproj (added)']);
    assert.deepEqual(end, {
      ...succeeded,
      staleMap: { repo: 'acme/api', kept: 'brewery', paths: ['a/A.csproj (added)'], more: 0 },
    });
  });

  it('records the first ten paths and counts the rest', () => {
    const named = Array.from({ length: 12 }, (_, n) => `p${n}/App.csproj (added)`);
    const { staleMap } = withStale(succeeded, 'acme/api', 'repo', named);
    assert.deepEqual(staleMap?.paths, named.slice(0, 10));
    assert.equal(staleMap?.more, 2);
  });

  it('counts none more for exactly ten paths', () => {
    const named = Array.from({ length: 10 }, (_, n) => `p${n}`);
    const { staleMap } = withStale(succeeded, 'acme/api', 'repo', named);
    assert.equal(staleMap?.paths.length, 10);
    assert.equal(staleMap?.more, 0);
  });

  it('cuts a path to the 1,000 characters the event keeps', () => {
    const long = `${'a'.repeat(1_100)}/App.csproj`;
    const { staleMap } = withStale(succeeded, 'acme/api', 'repo', [long, 'short']);
    assert.deepEqual(staleMap?.paths, [long.slice(0, 1_000), 'short']);
  });
});

// The batch's survey step and the check step that reads its map, as the fold keeps them.
const batchOf = (...more: Event[]) =>
  fold([
    eventBuilders['batch.ordered']({ batchId, order: { issue: 12 }, routeBy: deadlineAt }),
    recipeChosenBy.label({ batchId, recipe: 'pale', reason: 'l', source: 'label' }),
    ...more,
  ]).batches.get(batchId) ?? assert.fail();

type Outcome = Extract<Event, { type: 'step.finished' }>['outcome'];

/** An attempt of step `stepId`, scheduled by `route` when given, and finished as `outcome` when given. */
const attemptOf = (
  stepId: string,
  attempt: number,
  { route, outcome }: { route?: ScheduleRoute; outcome?: Outcome } = {},
): Event[] => [
  eventBuilders['step.scheduled']({
    batchId,
    stepId,
    attempt,
    deadlineAt,
    ...(route === undefined ? {} : { route }),
  }),
  ...(outcome === undefined
    ? []
    : [
        eventBuilders['step.started']({ at, batchId, stepId, attempt, worktree }),
        eventBuilders['step.finished']({ at, batchId, stepId, attempt, outcome }),
      ]),
];

const mapDone = (map: string): Outcome => ({
  kind: 'succeeded',
  output: { status: 'done', summary: 'surveyed', assumptions: [], map },
});

describe('surveyNeedsNoRun: whether the latest survey left a map no run need judge', () => {
  it('is true for a survey that found the map fresh or kept by the Brewery', () => {
    for (const map of ['fresh', 'brewery']) {
      const batch = batchOf(...attemptOf('survey', 1, { outcome: mapDone(map) }));
      assert.equal(surveyNeedsNoRun(batch, 'survey'), true, map);
    }
  });

  it('is false for a survey that wrote a new or a refreshed map', () => {
    for (const map of ['new', 'stale']) {
      const batch = batchOf(...attemptOf('survey', 1, { outcome: mapDone(map) }));
      assert.equal(surveyNeedsNoRun(batch, 'survey'), false, map);
    }
  });

  it('reads the latest attempt that succeeded', () => {
    const failed: Outcome = { kind: 'failed', retryable: false, reason: 'crashed' };
    const batch = batchOf(
      ...attemptOf('survey', 1, { outcome: mapDone('fresh') }),
      ...attemptOf('survey', 2, { outcome: mapDone('stale') }),
      ...attemptOf('survey', 3, { outcome: failed }),
    );
    assert.equal(surveyNeedsNoRun(batch, 'survey'), false);
    const earlier = batchOf(
      ...attemptOf('survey', 1, { outcome: mapDone('stale') }),
      ...attemptOf('survey', 2, { outcome: mapDone('fresh') }),
      ...attemptOf('survey', 3, { outcome: failed }),
    );
    assert.equal(surveyNeedsNoRun(earlier, 'survey'), true);
  });

  it('is false for a survey that has not finished, a step the batch lacks and an output that is no survey', () => {
    assert.equal(surveyNeedsNoRun(batchOf(...attemptOf('survey', 1)), 'survey'), false);
    const fresh = batchOf(...attemptOf('survey', 1, { outcome: mapDone('fresh') }));
    assert.equal(surveyNeedsNoRun(fresh, 'other'), false);
    const bare = batchOf(
      ...attemptOf('survey', 1, { outcome: { kind: 'succeeded', output: null } }),
    );
    assert.equal(surveyNeedsNoRun(bare, 'survey'), false);
  });
});

describe('agreed: a survey check that disagrees with the map the survey proposed (ADR 0298)', () => {
  const ref = { batchId, stepId: 'check', attempt: 1 };
  const survey = { of: 'survey', maxRounds: 2 };
  const back: ScheduleRoute = { from: 'check', why: 'failed' };
  /** The batch whose survey a route from `route` sent back once for each of `routes`. */
  const sentBack = (...routes: ScheduleRoute[]) =>
    batchOf(...routes.flatMap((route, n) => attemptOf('survey', n + 1, { route })));
  const failedRun: AttemptEnd = {
    ending: { kind: 'failed', retryable: false, reason: 'the run is red' },
  };
  const staleRun: AttemptEnd = {
    ...succeeded,
    staleMap: { repo: 'acme/api', kept: 'repo', paths: ['a/A.csproj (added)'], more: 0 },
  };

  it('leaves an end that agrees as it is', () => {
    const batch = sentBack();
    assert.equal(agreed(batch, ref, worktree, survey, succeeded), succeeded);
    const retried: AttemptEnd = {
      ending: { kind: 'failed', retryable: true, reason: 'the runner crashed' },
    };
    assert.equal(agreed(batch, ref, worktree, survey, retried), retried);
    const stuck: AttemptEnd = {
      ending: { kind: 'blocked', blockerKind: 'environment', summary: 'no' },
    };
    assert.equal(agreed(batch, ref, worktree, survey, stuck), stuck);
  });

  it('fails a run that is not retried back to the survey, naming the run', () => {
    assert.deepEqual(agreed(sentBack(), ref, worktree, survey, failedRun), {
      ending: {
        kind: 'failed',
        retryable: false,
        reason:
          'the test map the survey proposed disagrees with a run of acme/api: the run is red (ADR 0298)',
      },
    });
  });

  it('fails a run that left the map stale back to the survey, naming its paths, and drops the stale map', () => {
    const end = agreed(sentBack(), ref, worktree, survey, staleRun);
    assert.deepEqual(end, {
      ending: {
        kind: 'failed',
        retryable: false,
        reason:
          'the test map the survey proposed disagrees with a run of acme/api: a/A.csproj (added) (ADR 0298)',
      },
    });
  });

  it('names the paths of a stale map with a count of the rest', () => {
    const many: AttemptEnd = {
      ...succeeded,
      staleMap: { repo: 'acme/api', kept: 'repo', paths: ['a', 'b'], more: 3 },
    };
    const { ending } = agreed(sentBack(), ref, worktree, survey, many);
    assert.equal(
      ending.kind === 'failed' ? ending.reason.includes(': a, b and 3 more (') : null,
      true,
    );
  });

  it('keeps what else the end holds, the readings included', () => {
    const readings = [
      {
        result: 'exited' as const,
        durationMs: 0,
        check: 'test' as const,
        command: 'npm test',
        exitCode: 1,
        tail: '',
      },
    ];
    const end = agreed(sentBack(), ref, worktree, survey, { ...failedRun, readings });
    assert.deepEqual(end.readings, readings);
  });

  it('fails back while fewer rounds than the route allows came back, and sticks the batch after', () => {
    const once = sentBack(back);
    assert.equal(agreed(once, ref, worktree, survey, failedRun).ending.kind, 'failed');
    const twice = sentBack(back, back);
    assert.deepEqual(agreed(twice, ref, worktree, survey, failedRun), {
      ending: {
        kind: 'blocked',
        blockerKind: 'environment',
        summary:
          'no test map the survey proposed agrees with a run of acme/api: the run is red (ADR 0298)',
      },
    });
  });

  it('sticks a run that left the map stale once the rounds ran out, without its stale map', () => {
    const end = agreed(sentBack(back, back), ref, worktree, survey, staleRun);
    assert.deepEqual(end, {
      ending: {
        kind: 'blocked',
        blockerKind: 'environment',
        summary:
          'no test map the survey proposed agrees with a run of acme/api: a/A.csproj (added) (ADR 0298)',
      },
    });
  });

  it("counts only the rounds this check's failed route sent back", () => {
    const others = sentBack(
      { from: 'other', why: 'failed' },
      { from: 'check', why: 'findings' },
      back,
    );
    assert.equal(agreed(others, ref, worktree, survey, failedRun).ending.kind, 'failed');
  });
});

/** A module of the test map: its code and test areas and where its reports are written. */
const web: TestMapModule = {
  name: 'web',
  code: ['web/src/**'],
  tests: { paths: ['web/test/**'] },
  testReport: { format: 'junit', path: 'web/test-results.xml' },
  coverage: { format: 'lcov', path: 'web/coverage/lcov.info' },
};
const py: TestMapModule = {
  name: 'py',
  code: ['py/src/**'],
  tests: { paths: ['py/tests/**'] },
  testReport: { format: 'junit', path: 'py/report.xml' },
  coverage: 'none',
};
const billing: TestMapModule = {
  name: 'billing',
  code: ['svc/src/**'],
  tests: { projects: [{ path: 'svc/test/Billing.Tests' }] },
  testReport: { format: 'trx', path: 'svc/test/*/TestResults' },
  coverage: { format: 'cobertura', path: 'svc/coverage/*' },
};
const mapOf = (...modules: TestMapModule[]): MapRead => ({
  kind: 'map',
  map: { derivedFrom: { globs: ['**/*.csproj'], paths: [] }, modules },
});

type TestMapOptions = NonNullable<CheckRunnerOptions['testMap']>;

const refuses: Git = () =>
  Promise.reject(new Error('git is asked nothing: the reads are injected'));

describe('createStaleMap: the test map before a run, by its manifests (ADR 0282)', () => {
  const stale: ManifestFreshness = {
    kind: 'stale',
    added: ['svc/Billing.csproj'],
    removed: ['old/Old.csproj'],
  };
  const named = ['svc/Billing.csproj (added)', 'old/Old.csproj (removed)'];
  const live = new AbortController().signal;

  const setup = ({
    map = mapOf(web),
    manifests = { kind: 'fresh' } as ManifestFreshness,
    touched = [] as string[] | { unread: string },
    keptIn,
    start = base as string | null,
    withMap = true,
  }: {
    map?: MapRead;
    manifests?: ManifestFreshness;
    touched?: string[] | { unread: string };
    keptIn?: 'repo' | 'brewery';
    /** Where the batch's change starts in the repository; null when it has no start there. */
    start?: string | null;
    withMap?: boolean;
  } = {}) => {
    const asked: string[] = [];
    const signals: (AbortSignal | undefined)[] = [];
    const testMap: TestMapOptions = {
      at: async (repo, rev, signal) => {
        asked.push(`map of ${repo} at ${rev}`);
        signals.push(signal);
        return map;
      },
      manifests: async (root, read, signal) => {
        asked.push(`manifests ${read.derivedFrom.globs.join(' ')} in ${root}`);
        signals.push(signal);
        return manifests;
      },
      touched: async (repo, from, to, paths, signal) => {
        asked.push(`touched ${paths.join(' ')} in ${repo} from ${from} to ${to}`);
        signals.push(signal);
        return Array.isArray(touched) ? { paths: touched } : touched;
      },
      ...(keptIn === undefined ? {} : { keptIn: () => keptIn }),
    };
    const reads = createStaleMap({
      git: refuses,
      clone: () => join('/work', 'acme.api', 'clone.git'),
      platform: 'linux',
      testReportsOf: () => ({ reports: [] }),
      testReport: () => undefined,
      ...(withMap ? { testMap } : {}),
    });
    const baseOnce = () => {
      asked.push('base');
      return Promise.resolve(start ?? undefined);
    };
    return { manifests: () => reads.manifests(worktree, live, baseOnce), asked, signals };
  };

  it('reads nothing of a repository with no test map source', async () => {
    const { manifests, asked } = setup({ withMap: false });
    assert.deepEqual(await manifests(), {});
    assert.deepEqual(asked, []);
  });

  it("reads the map at the attempt's branch, which holds the base merge, and lists nothing of a map that is none or unreadable", async () => {
    for (const map of [
      { kind: 'none' },
      { kind: 'unreadable', reason: 'it is not JSONC' },
    ] as const) {
      const { manifests, asked } = setup({ map });
      assert.deepEqual(await manifests(), { tip: map });
      assert.deepEqual(asked, [`map of acme/api at ${branch}`]);
    }
  });

  it('takes a map whose manifests are fresh as it is, and asks nothing of the base', async () => {
    const map = mapOf(web);
    const { manifests, asked, signals } = setup({ map });
    assert.deepEqual(await manifests(), { tip: map });
    assert.deepEqual(asked, [`map of acme/api at ${branch}`, `manifests **/*.csproj in ${tree}`]);
    assert.deepEqual(signals, [live, live]);
  });

  it('sticks the step on its environment when the manifests cannot be listed', async () => {
    const { manifests } = setup({ manifests: { kind: 'unread', reason: 'fatal: bad index' } });
    assert.deepEqual(await manifests(), {
      end: {
        ending: {
          kind: 'blocked',
          blockerKind: 'environment',
          summary: 'the manifests of the test map of acme/api cannot be listed: fatal: bad index',
        },
      },
    });
  });

  it("fails the step when the change touched the map or a manifest its globs match, asking of the change from the base to the branch's tip", async () => {
    const { manifests, asked, signals } = setup({
      manifests: stale,
      touched: ['svc/Billing.csproj'],
    });
    assert.deepEqual(await manifests(), {
      end: {
        ending: {
          kind: 'failed',
          retryable: false,
          reason:
            'the test map of acme/api is stale: its derivedFrom.globs match ' +
            'svc/Billing.csproj (added), old/Old.csproj (removed); ' +
            'update .foedrum/test-map.jsonc in this change (ADR 0274, ADR 0282)',
        },
      },
    });
    assert.deepEqual(asked, [
      `map of acme/api at ${branch}`,
      `manifests **/*.csproj in ${tree}`,
      'base',
      `touched .foedrum/test-map.jsonc **/*.csproj in acme/api from ${base} to ${branch}`,
    ]);
    assert.deepEqual(signals, [live, live, live]);
  });

  it('names ten stale manifests in the reason and counts the rest', async () => {
    const many: ManifestFreshness = {
      kind: 'stale',
      added: Array.from({ length: 12 }, (_, n) => `p${n}/App.csproj`),
      removed: [],
    };
    const { manifests } = setup({ manifests: many, touched: ['p0/App.csproj'] });
    const { end } = (await manifests()) as { end: AttemptEnd };
    const reason = end.ending.kind === 'failed' ? end.ending.reason : assert.fail();
    assert.match(reason, /p8\/App\.csproj \(added\), p9\/App\.csproj \(added\) and 2 more;/);
    assert.ok(!reason.includes('p10/'), reason);
  });

  it('records a map the change did not touch as stale without failing the step', async () => {
    const map = mapOf(web);
    const { manifests } = setup({ map, manifests: stale, touched: [] });
    assert.deepEqual(await manifests(), { tip: map, stale: { kept: 'repo', named } });
  });

  it('sticks the step on its environment when the files the change touched cannot be read', async () => {
    const { manifests } = setup({ manifests: stale, touched: { unread: 'fatal: bad object' } });
    assert.deepEqual(await manifests(), {
      end: {
        ending: {
          kind: 'blocked',
          blockerKind: 'environment',
          summary: 'the files the change of acme/api touched cannot be read: fatal: bad object',
        },
      },
    });
  });

  it('only names a Brewery-kept map stale, which a batch cannot change: what the change touched is not read', async () => {
    const map = mapOf(web);
    const { manifests, asked } = setup({
      map,
      manifests: stale,
      keptIn: 'brewery',
      touched: ['svc/Billing.csproj'],
    });
    assert.deepEqual(await manifests(), { tip: map, stale: { kept: 'brewery', named } });
    assert.deepEqual(
      asked.filter((line) => line.startsWith('touched')),
      [],
    );
  });

  it('only names the stale map when the batch has no start in the repository to read the change from', async () => {
    const map = mapOf(web);
    const { manifests, asked } = setup({
      map,
      manifests: stale,
      start: null,
      touched: ['svc/Billing.csproj'],
    });
    assert.deepEqual(await manifests(), { tip: map, stale: { kept: 'repo', named } });
    assert.deepEqual(
      asked.filter((line) => line.startsWith('touched')),
      [],
    );
  });
});

describe('createStaleMap: the test map after a passing run, by its reports (ADR 0282)', () => {
  const webModule: EffectiveModule = { module: web, added: false };
  const pyModule: EffectiveModule = { module: py, added: false };

  /** A leaf test of a report, placed at `file` when given. */
  const test = (name: string, file?: string, leaf = true) => ({
    name,
    result: 'passed' as const,
    leaf,
    detail: '',
    ...(file === undefined ? {} : { location: { file, line: 3 } }),
  });
  const wrote = (...tests: ReturnType<typeof test>[]): ReturnType<ModuleReports> => ({
    reports: [{ tests, other: '' }],
  });

  const setup = ({
    found = (pattern: string) => ({ paths: [join(tree, pattern)] }),
    reported = {} as Record<string, ReturnType<ModuleReports>>,
    files = [] as string[],
    real = tree,
    platform = 'linux' as NodeJS.Platform,
    written = undefined as { format: 'junit'; path: string } | undefined,
  }: {
    found?: TestMapOptions['reports'];
    reported?: Record<string, ReturnType<ModuleReports>>;
    files?: string[];
    real?: string;
    platform?: NodeJS.Platform;
    written?: { format: 'junit'; path: string };
  } = {}) => {
    const reads = createStaleMap({
      git: refuses,
      clone: () => join('/work', 'acme.api', 'clone.git'),
      platform,
      testReportsOf: ({ name }) => reported[name] ?? { reports: [] },
      testReport: () => written,
      testMap: {
        at: async () => ({ kind: 'none' }),
        reports: found,
        realPath: () => real,
        exists: (path) => files.some((file) => join(tree, file) === path),
      },
    });
    return (...modules: EffectiveModule[]) => reads.staleByRun(worktree, modules);
  };

  describe("a module's report path holding no report", () => {
    const none = () => ({ paths: [] });

    it('names a module the base lists whose report path holds none', () => {
      assert.deepEqual(setup({ found: none })(webModule), [
        'web/test-results.xml (no report of module "web")',
      ]);
    });

    it('names no module only the batch adds, which was looked for already', () => {
      assert.deepEqual(setup({ found: none })({ module: web, added: true }), []);
    });

    it('names no module whose report path cannot be looked for', () => {
      const refused = () => ({ refused: 'it leads out of the worktree' });
      assert.deepEqual(setup({ found: refused })(webModule), []);
    });

    it('names no module whose report path holds a report', () => {
      assert.deepEqual(setup()(webModule, pyModule), []);
    });
  });

  describe('a test a report places outside every area of the map', () => {
    it('names the file by its first test', () => {
      const run = setup({
        reported: {
          web: wrote(test('greets', 'greets.test.mjs'), test('greets twice', 'greets.test.mjs')),
        },
        files: ['greets.test.mjs'],
      });
      assert.deepEqual(run(webModule), ['test greets at greets.test.mjs outside the map']);
    });

    it('names no test inside the code or test areas of a module', () => {
      const run = setup({
        reported: {
          web: wrote(
            test('renders', 'web/test/render.test.mjs'),
            test('boots', 'web/src/boot.mjs'),
          ),
        },
        files: ['web/test/render.test.mjs', 'web/src/boot.mjs'],
      });
      assert.deepEqual(run(webModule), []);
    });

    it('names no suite, and no test the report places nowhere', () => {
      const run = setup({
        reported: {
          web: wrote(
            test('suite', 'greets.test.mjs', false),
            test('greets'),
            test('adds', 'gone.test.mjs'),
          ),
        },
        files: ['greets.test.mjs'],
      });
      assert.deepEqual(run(webModule), []);
    });

    it('reads a relative location from the root before the folder of its module', () => {
      const run = setup({
        reported: { py: wrote(test('test_adds', 'tests/test_x.py')) },
        files: ['py/tests/test_x.py', 'tests/test_x.py'],
      });
      assert.deepEqual(run(pyModule), ['test test_adds at tests/test_x.py outside the map']);
    });

    it("reads a relative location from the folder of its own module's globs, inside the map there", () => {
      const run = setup({
        reported: { py: wrote(test('test_adds', 'tests/test_x.py')) },
        files: ['py/tests/test_x.py'],
      });
      assert.deepEqual(run(pyModule), []);
    });

    it("reads a relative location from no other module's folder", () => {
      const run = setup({
        reported: { py: wrote(test('test_adds', 'scripts/x.py')) },
        files: ['web/scripts/x.py'],
      });
      assert.deepEqual(run(webModule, pyModule), []);
    });

    it('takes an absolute location under the worktree as the file it names, whether or not the file is listed', () => {
      const run = setup({
        reported: { web: wrote(test('greets', join(tree, 'tools', 'greets.test.mjs'))) },
      });
      assert.deepEqual(run(webModule), ['test greets at tools/greets.test.mjs outside the map']);
    });

    it("takes an absolute location under the worktree's real path as one under the worktree", () => {
      const real = join('/private', 'work', 'acme.api', 'green');
      const run = setup({
        real,
        reported: {
          web: wrote(
            test('renders', join(real, 'web', 'test', 'render.test.mjs')),
            test('greets', join(real, 'tools', 'greets.test.mjs')),
          ),
        },
      });
      assert.deepEqual(run(webModule), ['test greets at tools/greets.test.mjs outside the map']);
    });

    it('names no test at an absolute location outside the worktree and its real path', () => {
      const run = setup({
        real: join('/private', 'work', 'acme.api', 'green'),
        reported: { web: wrote(test('greets', join('/elsewhere', 'greets.test.mjs'))) },
      });
      assert.deepEqual(run(webModule), []);
    });

    it('leaves the tests of a TRX report unread', () => {
      const run = setup({
        reported: { billing: wrote(test('greets', 'greets.test.mjs')) },
        files: ['greets.test.mjs'],
      });
      assert.deepEqual(run({ module: billing, added: false }), []);
    });

    it('says nothing of a module whose reports cannot be read', () => {
      const run = setup({
        reported: { web: { failed: 'it is not JUnit XML' }, py: { stuck: 'it names a folder' } },
        files: ['greets.test.mjs'],
      });
      assert.deepEqual(run(webModule, pyModule), []);
    });

    it("reads the tests of a module only the batch's map adds too", () => {
      const run = setup({
        reported: { py: wrote(test('test_adds', 'tools/x_test.py')) },
        files: ['tools/x_test.py'],
      });
      assert.deepEqual(run(webModule, { module: py, added: true }), [
        'test test_adds at tools/x_test.py outside the map',
      ]);
    });

    it('names a file once where the file system folds case, and each where it tells case apart', () => {
      const reported = {
        web: wrote(test('greets', 'Greets.test.mjs'), test('greets twice', 'greets.test.mjs')),
      };
      const files = ['Greets.test.mjs', 'greets.test.mjs'];
      assert.deepEqual(setup({ reported, files, platform: 'win32' })(webModule), [
        'test greets at Greets.test.mjs outside the map',
      ]);
      assert.deepEqual(setup({ reported, files, platform: 'linux' })(webModule), [
        'test greets at Greets.test.mjs outside the map',
        'test greets twice at greets.test.mjs outside the map',
      ]);
    });
  });

  describe('the test report foedrum.jsonc names', () => {
    const only =
      (...present: string[]): TestMapOptions['reports'] =>
      (pattern, root) => ({
        paths: present.includes(pattern) ? [join(root, pattern)] : [],
      });

    it('names none when foedrum.jsonc names no test report', () => {
      assert.deepEqual(setup()(webModule), []);
    });

    it("names none written under a module's report path or its coverage path", () => {
      for (const path of ['web/test-results.xml', 'web/coverage/lcov.info']) {
        const run = setup({
          found: only('web/test-results.xml', 'web/coverage/lcov.info'),
          written: { format: 'junit', path },
        });
        assert.deepEqual(run(webModule), [], path);
      }
    });

    it('names a report the run wrote under no module', () => {
      const run = setup({
        found: only('web/test-results.xml', 'out/results.xml'),
        written: { format: 'junit', path: 'out/results.xml' },
      });
      assert.deepEqual(run(webModule), ['out/results.xml (a report outside the map)']);
    });

    it('names none the run did not write, or that cannot be looked for', () => {
      const written = { format: 'junit' as const, path: 'out/results.xml' };
      const missing = setup({ found: only('web/test-results.xml'), written });
      assert.deepEqual(missing(webModule), []);
      const refused = setup({
        found: (pattern) =>
          pattern === 'out/results.xml'
            ? { refused: 'it leads out' }
            : { paths: [join(tree, pattern)] },
        written,
      });
      assert.deepEqual(refused(webModule), []);
    });

    it('names it after a module without a report and a test outside the map', () => {
      const run = setup({
        found: only('web/test-results.xml', 'out/results.xml'),
        reported: { web: wrote(test('greets', 'greets.test.mjs')) },
        files: ['greets.test.mjs'],
        written: { format: 'junit', path: 'out/results.xml' },
      });
      assert.deepEqual(run(webModule, pyModule), [
        'py/report.xml (no report of module "py")',
        'test greets at greets.test.mjs outside the map',
        'out/results.xml (a report outside the map)',
      ]);
    });
  });
});
