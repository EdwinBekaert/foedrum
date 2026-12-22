// The Maltster's survey around the brewer runner: a survey needs no session when the
// base's test map is fresh or the Brewery keeps it, and the Maltster's commits may change the test
// map only, through injected maps, manifests, git and an inner runner.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { namedPaths, surveyed } from '../../src/checks/survey.ts';
import type { ManifestFreshness, MapRead } from '../../src/checks/test-map.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { readOutDoc, SurveyOutDoc } from '../../src/schemas/out-doc.ts';
import type { TestMap } from '../../src/schemas/test-map.ts';
import type { GitResult } from '../../src/workspace/git.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

const worktree = join('/work', 'acme.api', 'attempts', '12-1', 'survey', '1');
const clone = join('/work', 'acme.api', 'clone.git');
const ref = { batchId: '12-1', stepId: 'survey', attempt: 1 };
const deadlineAt = '2026-10-31T12:30:00.000Z';
const base = 'a'.repeat(40);

const events: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'l' }),
  eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    ...ref,
    worktree: { repo: 'acme/api', path: worktree, branch: 'foedrum/12-1/survey/1', commit: base },
  }),
];

const mapWithoutDocs: TestMap = {
  derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
  modules: [
    {
      name: 'api',
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      testReport: { format: 'tap', path: 'reports/test.tap' },
      coverage: 'none',
    },
  ],
};
// A whole map: its docs part says the repository has no documentation.
const map = { ...mapWithoutDocs, docs: 'none' } as TestMap;

const proposed: AttemptEnd = {
  ending: {
    kind: 'succeeded',
    output: { status: 'done', summary: 'Proposed the test map', map: 'new' },
  },
};

const setup = ({
  read = { kind: 'none' } as MapRead,
  keptIn = 'repo' as 'repo' | 'brewery',
  manifests = { kind: 'fresh' } as ManifestFreshness,
  /** What the inner runner's attempt ends with. */
  inner = proposed,
  /** The files git says the attempt's commits changed. */
  changed = ['.foedrum/test-map.jsonc'],
  /** The batch's events, up to the survey attempt's start. */
  started: before = events,
  /** Whether the step is a survey, and whether its brewer names testMapOnly. */
  kinds = { survey: true, mapOnly: true },
  /** What git's list of changed files answers, when not the files above. */
  listed = undefined as { code: number; stdout: string; stderr: string } | undefined,
  /** What git's list of changed files answers, call by call; the last answer repeats. */
  answers = undefined as GitResult[] | undefined,
  /** Called while the wrapper reads the base's map. */
  reading = () => {},
  /** Called while git lists the files the attempt's commits changed. */
  listing = () => {},
  /** The inner runner, when not one whose attempt ends at once with `inner`. */
  session = undefined as BrewerRunner | undefined,
} = {}) => {
  let listings = 0;
  const asked: string[] = [];
  const started: AttemptStart[] = [];
  const runner: BrewerRunner = session ?? {
    start: (attempt) => {
      started.push(attempt);
      return { ended: Promise.resolve(inner), stop: () => {} };
    },
    progress: () => undefined,
  };
  const survey = surveyed({
    runner,
    state: () => fold(before),
    surveys: ({ stepId }) => kinds.survey && stepId === 'survey',
    mapOnly: ({ stepId }) => kinds.mapOnly && stepId === 'survey',
    testMap: async (repo, commit) => {
      asked.push(`map of ${repo} at ${commit}`);
      reading();
      return read;
    },
    keptIn: () => keptIn,
    manifests: async (root, read) => {
      asked.push(`manifests ${read.derivedFrom.globs.join(' ')} in ${root}`);
      return manifests;
    },
    git: async (cwd, args) => {
      asked.push(`git ${args.join(' ')} in ${cwd}`);
      listing();
      if (answers !== undefined) {
        listings += 1;
        return answers[Math.min(listings, answers.length) - 1] as GitResult;
      }
      return listed ?? { code: 0, stdout: changed.map((path) => `${path}\0`).join(''), stderr: '' };
    },
    clone: () => clone,
  });
  const last = before.findLast((event) => event.type === 'step.started');
  assert.ok(last?.type === 'step.started');
  const attempt = { batchId: last.batchId, stepId: last.stepId, attempt: last.attempt };
  const run = () =>
    survey.start({ ref: attempt, limits: { outDoc: { file: 'survey.md', schema: SurveyOutDoc } } })
      .ended;
  return { run, asked, started, progress: () => survey.progress(attempt) };
};

/** The map an end's out doc says the survey left, read as the driver keeps it. */
const mapOfDoc = (end: AttemptEnd): string | undefined => {
  assert.ok(end.outDoc !== undefined, 'the end carries its out doc');
  const read = readOutDoc(end.outDoc, SurveyOutDoc);
  assert.ok(read.valid, read.valid ? '' : read.reason);
  return read.frontmatter.status === 'done' ? read.frontmatter.map : undefined;
};

describe('surveyed: the Maltster runs only for a missing or stale map (ADR 0298)', () => {
  it("skips the survey when the base's map is fresh, with no session", async () => {
    const { run, asked, started } = setup({ read: { kind: 'map', map } });
    const end = await run();
    assert.deepEqual(started, []);
    assert.equal(end.ending.kind, 'succeeded');
    assert.equal(mapOfDoc(end), 'fresh');
    assert.deepEqual(
      end.ending.kind === 'succeeded' && (end.ending.output as { map?: string }).map,
      'fresh',
    );
    assert.deepEqual(asked, [
      `map of acme/api at ${base}`,
      `manifests **/package.json in ${worktree}`,
    ]);
  });

  it("survey wrapper forwards the inner runner's progress while a brewer's session runs", async () => {
    const reported = { lastProgressAt: new Date(deadlineAt), turnsWithoutProgress: 3 };
    let began = () => {};
    const running = new Promise<void>((resolve) => {
      began = resolve;
    });
    const { run, progress } = setup({
      session: {
        start: () => {
          began();
          return { ended: new Promise<AttemptEnd>(() => {}), stop: () => {} };
        },
        progress: () => reported,
      },
    });
    void run();
    await running;
    assert.deepEqual(progress(), reported);
  });

  it('an attempt being read by a guard reports no turns without progress', async () => {
    const seen: (number | undefined)[] = [];
    const { run, progress } = setup({
      reading: () => seen.push(progress()?.turnsWithoutProgress),
    });
    await run();
    assert.deepEqual(seen, [0]);
  });

  it('an attempt whose commits testMapOnly is listing reports no turns without progress', async () => {
    const seen: (number | undefined)[] = [];
    const { run, progress } = setup({
      listing: () => seen.push(progress()?.turnsWithoutProgress),
    });
    await run();
    assert.deepEqual(seen, [0]);
  });

  it('a fresh map with no docs part runs the survey', async () => {
    const { run, started } = setup({ read: { kind: 'map', map: mapWithoutDocs } });
    const end = await run();
    assert.equal(started.length, 1);
    assert.deepEqual(end, proposed);
  });

  it('a survey under the Brewery fallback ends without a session', async () => {
    const { run, asked, started } = setup({ keptIn: 'brewery' });
    const end = await run();
    assert.deepEqual(started, []);
    assert.equal(end.ending.kind, 'succeeded');
    assert.equal(mapOfDoc(end), 'brewery');
    // A survey cannot write the Brewery: its map is not even read.
    assert.deepEqual(asked, []);
  });

  it("runs the Maltster's session when the base has no map, and takes its commit of the test map", async () => {
    const { run, asked, started } = setup();
    const end = await run();
    assert.equal(started.length, 1);
    assert.deepEqual(end, proposed);
    assert.deepEqual(asked, [
      `map of acme/api at ${base}`,
      `git diff --name-only -z --no-renames ${base} refs/heads/foedrum/12-1/survey/1 in ${clone}`,
    ]);
  });

  it("runs the Maltster's session when the base's map is stale by its manifests", async () => {
    const stale: ManifestFreshness = { kind: 'stale', added: ['svc/package.json'], removed: [] };
    const { run, started } = setup({ read: { kind: 'map', map }, manifests: stale });
    const end = await run();
    assert.equal(started.length, 1);
    assert.deepEqual(end, proposed);
  });

  it("runs the Maltster's session when the base's map cannot be read", async () => {
    const { run, started } = setup({ read: { kind: 'unreadable', reason: 'not JSON' } });
    await run();
    assert.equal(started.length, 1);
  });

  it('runs the Maltster again when its check sent the survey back, though the map it proposed is fresh', async () => {
    const tip = 'c'.repeat(40);
    const back: Event[] = [
      ...events,
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...ref,
        outcome: proposed.ending as never,
      }),
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'survey-check',
        attempt: 1,
        deadlineAt,
      }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'survey-check',
        attempt: 1,
      }),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'survey-check',
        attempt: 1,
        outcome: { kind: 'failed', retryable: false, reason: 'the map disagrees' },
      }),
      eventBuilders['step.scheduled']({
        ...ref,
        attempt: 2,
        deadlineAt,
        route: { from: 'survey-check', why: 'failed' },
      }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        ...ref,
        attempt: 2,
        worktree: {
          repo: 'acme/api',
          path: worktree,
          branch: 'foedrum/12-1/survey/2',
          commit: tip,
        },
      }),
    ];
    // Its worktree holds the map survey #1 proposed, which its manifests match.
    const { run, started } = setup({ read: { kind: 'map', map }, started: back });
    const end = await run();
    assert.equal(started.length, 1);
    assert.deepEqual(end, proposed);
  });

  it('runs the Maltster again on a retry in the round its check sent back', async () => {
    const tip = 'c'.repeat(40);
    const retried: Event[] = [
      ...events,
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...ref,
        outcome: proposed.ending as never,
      }),
      eventBuilders['step.scheduled']({
        batchId: '12-1',
        stepId: 'survey-check',
        attempt: 1,
        deadlineAt,
      }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'survey-check',
        attempt: 1,
      }),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'survey-check',
        attempt: 1,
        outcome: { kind: 'failed', retryable: false, reason: 'the map disagrees' },
      }),
      eventBuilders['step.scheduled']({
        ...ref,
        attempt: 2,
        deadlineAt,
        route: { from: 'survey-check', why: 'failed' },
      }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        ...ref,
        attempt: 2,
        worktree: {
          repo: 'acme/api',
          path: worktree,
          branch: 'foedrum/12-1/survey/2',
          commit: tip,
        },
      }),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...ref,
        attempt: 2,
        outcome: { kind: 'failed', retryable: true, reason: 'the guard testMapOnly: …' },
      }),
      eventBuilders['step.scheduled']({ ...ref, attempt: 3, deadlineAt, retry: true }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        ...ref,
        attempt: 3,
        worktree: {
          repo: 'acme/api',
          path: worktree,
          branch: 'foedrum/12-1/survey/3',
          commit: tip,
        },
      }),
    ];
    // Its worktree holds the map survey #1 proposed, which its manifests match.
    const { run, started } = setup({ read: { kind: 'map', map }, started: retried });
    const end = await run();
    assert.equal(started.length, 1);
    assert.deepEqual(end, proposed);
  });

  it('blocks the survey on its environment when the manifests cannot be listed', async () => {
    const unread = { kind: 'unread', reason: 'fatal: not a git repository' } as const;
    const { run, started } = setup({ read: { kind: 'map', map }, manifests: unread });
    const end = await run();
    assert.deepEqual(started, []);
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'the manifests of the test map of acme/api cannot be listed: fatal: not a git repository',
    });
  });

  it('the Maltster may change only the test map', async () => {
    const { run } = setup({ changed: ['.foedrum/test-map.jsonc', 'src/app.ts', 'package.json'] });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason:
        'the guard testMapOnly: the attempt changed src/app.ts, package.json; it may change .foedrum/test-map.jsonc only',
    });
  });

  it("blocks the Maltster's attempt on its environment when git cannot list its commits: regression test", async () => {
    const { run } = setup({
      listed: { code: 128, stdout: '', stderr: 'warning: x\nfatal: bad object\n' },
    });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'the guard testMapOnly cannot read the commits of step survey: fatal: bad object',
    });
  });

  describe('when git times out listing its commits (#1911)', () => {
    const timedOut: GitResult = {
      code: null,
      stdout: '',
      stderr: 'git timed out after 30000 ms',
      killed: 'timed-out',
    };
    const listing = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });
    const listCalls = (asked: readonly string[]) =>
      asked.filter((call) => call.startsWith('git diff --name-only')).length;

    it('lists them again, and ends as it would have without the timeout (the map alone)', async () => {
      const { run, asked } = setup({ answers: [timedOut, listing('.foedrum/test-map.jsonc\0')] });
      const end = await run();
      assert.deepEqual(end, proposed);
      assert.equal(listCalls(asked), 2);
    });

    it('lists them again, and ends as it would have without the timeout (a file beside the map)', async () => {
      const { run } = setup({
        answers: [timedOut, listing('.foedrum/test-map.jsonc\0src/app.ts\0')],
      });
      const end = await run();
      assert.deepEqual(end.ending, {
        kind: 'failed',
        retryable: true,
        reason:
          'the guard testMapOnly: the attempt changed src/app.ts; it may change .foedrum/test-map.jsonc only',
      });
    });

    it('lists them again after each of several timeouts', async () => {
      const { run } = setup({
        answers: [timedOut, timedOut, listing('.foedrum/test-map.jsonc\0')],
      });
      assert.deepEqual(await run(), proposed);
    });

    it('is blocked on the environment, with its reason, when the listing keeps timing out: regression test', async () => {
      const { run } = setup({ answers: [timedOut] });
      const end = await run();
      assert.deepEqual(end.ending, {
        kind: 'blocked',
        blockerKind: 'environment',
        summary:
          'the guard testMapOnly cannot read the commits of step survey: git timed out after 30000 ms',
      });
    });

    it('lists them again when it keeps timing out, and then stops within a limit', async () => {
      const { run, asked } = setup({ answers: [timedOut] });
      await run();
      const calls = listCalls(asked);
      assert.ok(calls >= 2, `listed ${calls} time(s)`);
      assert.ok(calls <= 10, `listed ${calls} times`);
    });

    it('lists them once when git fails for another reason: regression test', async () => {
      const { run, asked } = setup({
        answers: [{ code: 128, stdout: '', stderr: 'fatal: bad object\n' }],
      });
      await run();
      assert.equal(listCalls(asked), 1);
    });
  });

  it("names git's last line of a CRLF stderr when it cannot list the commits: regression test", async () => {
    const { run } = setup({
      listed: { code: 128, stdout: '', stderr: 'warning: x\r\nfatal: bad object\r\n  \r\n' },
    });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'the guard testMapOnly cannot read the commits of step survey: fatal: bad object',
    });
  });

  it('names ten of the files beside the test map and counts the rest: regression test', async () => {
    const files = Array.from({ length: 12 }, (_, at) => `src/f${at + 1}.ts`);
    const { run } = setup({ changed: ['.foedrum/test-map.jsonc', ...files] });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason: `the guard testMapOnly: the attempt changed ${files.slice(0, 10).join(', ')} and 2 more; it may change .foedrum/test-map.jsonc only`,
    });
  });

  it('names the first ten of 11 refused paths and says and 1 more', () => {
    const files = Array.from({ length: 11 }, (_, at) => `src/f${at + 1}.ts`);
    assert.equal(
      namedPaths(files),
      'src/f1.ts, src/f2.ts, src/f3.ts, src/f4.ts, src/f5.ts, src/f6.ts, src/f7.ts, src/f8.ts, src/f9.ts, src/f10.ts and 1 more',
    );
  });

  it('names all of exactly ten refused paths with no count of more', () => {
    const files = Array.from({ length: 10 }, (_, at) => `src/f${at + 1}.ts`);
    assert.equal(
      namedPaths(files),
      'src/f1.ts, src/f2.ts, src/f3.ts, src/f4.ts, src/f5.ts, src/f6.ts, src/f7.ts, src/f8.ts, src/f9.ts, src/f10.ts',
    );
  });

  it('lets a survey without testMapOnly commit beside the map, reading no commits: regression test', async () => {
    const { run, asked } = setup({
      changed: ['.foedrum/test-map.jsonc', 'src/app.ts'],
      kinds: { survey: true, mapOnly: false },
    });
    const end = await run();
    assert.deepEqual(end, proposed);
    assert.deepEqual(asked, [`map of acme/api at ${base}`]);
  });

  it('keeps a brewer with testMapOnly that is no survey to the map: regression test', async () => {
    const { run, asked } = setup({
      changed: ['.foedrum/test-map.jsonc', 'src/app.ts'],
      kinds: { survey: false, mapOnly: true },
    });
    const end = await run();
    assert.equal(end.ending.kind === 'failed' && end.ending.retryable, true);
    // No survey: its map is not read before the session.
    assert.ok(!asked.some((line) => line.startsWith('map of')), asked.join('\n'));
  });

  it('fails a survey whose out doc says the Brewery keeps the map, which only the engine says: regression test', async () => {
    const inner: AttemptEnd = {
      ending: { kind: 'succeeded', output: { status: 'done', summary: 'Fine', map: 'brewery' } },
    };
    const { run } = setup({ inner });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason:
        'the survey says its map is brewery, which only Foedrum says before a survey runs: say new or stale',
    });
  });

  it('fails a survey whose out doc says the map is fresh, which only the engine says', async () => {
    const inner: AttemptEnd = {
      ending: { kind: 'succeeded', output: { status: 'done', summary: 'Fine', map: 'fresh' } },
    };
    const { run } = setup({ inner });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason:
        'the survey says its map is fresh, which only Foedrum says before a survey runs: say new or stale',
    });
  });
});
