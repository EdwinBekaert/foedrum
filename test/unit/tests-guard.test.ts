// The testsUnchanged guard around the brewer runner: once an attempt of a guarded step
// succeeded, it reads from git what the proven step committed and the test files at the attempt's
// branch, and fails the attempt when it changed or removed a line the step added to a test file of
// the test map. Runs with the fake brewer runner and a fake git.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { MapRead, ReadTestMapAt } from '../../src/checks/test-map.ts';
import { guardTests } from '../../src/checks/tests-guard.ts';
import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { blockedBy, fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import type { Git, GitOptions, GitResult } from '../../src/workspace/git.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { type Behaviour, behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';

const root = join('/work', 'acme.api', 'attempts', '12-1');
const clone = join('/work', 'acme.api', 'clone.git');
const deadlineAt = '2026-10-18T12:30:00.000Z';
const gaugeStart = 'a'.repeat(40);
const implementStart = 'c'.repeat(40);
/** The tip of the branch the Gauger's succeeded attempt committed on, recorded when it finished. */
const gaugeTip = 'd'.repeat(40);
const ref: AttemptRef = { batchId: '12-1', stepId: 'implement', attempt: 1 };

const worktree = (stepId: string, commit: string) => ({
  repo: 'acme/api',
  path: join(root, stepId, '1'),
  branch: `foedrum/12-1/${stepId}/1`,
  commit,
});
const ordered: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'pint', reason: 'l' }),
];
const gauged: Event[] = [
  eventBuilders['step.scheduled']({ batchId: '12-1', stepId: 'gauge', attempt: 1, deadlineAt }),
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'gauge',
    attempt: 1,
    worktree: worktree('gauge', gaugeStart),
  }),
  eventBuilders['step.finished']({
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'gauge',
    attempt: 1,
    outcome: { kind: 'succeeded', output: null },
    tip: gaugeTip,
  }),
];
const implementing: Event[] = [
  eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
  eventBuilders['step.started']({
    at: '2026-10-15T12:00:00.000Z',
    ...ref,
    worktree: worktree('implement', implementStart),
  }),
];

const gaugeDiff = [
  'diff --git a/test/add.test.mjs b/test/add.test.mjs',
  '--- /dev/null',
  '+++ b/test/add.test.mjs',
  '@@ -0,0 +1,3 @@',
  "+test('adds two numbers', () => {",
  '+  assert.equal(add(1, 2), 3);',
  '+});',
  '',
].join('\n');

const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });
/** What the runner answers for a git call it killed at its deadline. */
const timedOut: GitResult = {
  code: null,
  stdout: '',
  stderr: 'git timed out after 10000 ms',
  killed: 'timed-out',
};

/** A test map whose one module keeps its tests under `tests`. */
const mapOf = (tests: string): MapRead => ({
  kind: 'map',
  map: {
    derivedFrom: { globs: ['package.json'], paths: ['package.json'] },
    modules: [
      {
        name: 'api',
        code: ['src/**'],
        tests: { paths: [tests] },
        testReport: { format: 'tap', path: 'report.tap' },
        coverage: 'none',
      },
    ],
  },
});
const none: MapRead = { kind: 'none' };
/** The red test file's lines as the Gauger committed them. */
const gaugeLines = ["test('adds two numbers', () => {", '  assert.equal(add(1, 2), 3);', '});'];
/** The red test file at the attempt's tip: as the Gauger left it, weakened, or without its `});`. */
const tips = {
  kept: { 'test/add.test.mjs': gaugeLines },
  weakened: {
    'test/add.test.mjs': gaugeLines.map((line) =>
      line.replace('assert.equal(add(1, 2), 3)', 'assert.ok(add(1, 2))'),
    ),
  },
  closing: { 'test/add.test.mjs': gaugeLines.slice(0, 2) },
} satisfies Record<string, Record<string, readonly string[]>>;
/** The object id the fake clone gives a file at the attempt's tip, or (`c`) where the proven step started. */
const blobOf = (path: string, at = 'b') => `${at}${path.length.toString().padStart(39, '0')}`;

const setup = ({
  events = [...ordered, ...gauged, ...implementing],
  behaviour = behave.succeed(),
  protects = 'gauge' as string | null,
  git: gitOverride,
  maps,
  mapAt,
  tip = tips.weakened,
  before = {},
  listings = {},
  changed = '',
  revList = '',
  platform = 'linux',
  offLine = [],
  gone = [],
  history = [],
  cannotPlace = false,
  timesOut,
}: {
  events?: Event[];
  behaviour?: Behaviour;
  /** `null`: the step has no testsUnchanged guard. */
  protects?: string | null;
  git?: Git;
  /** The test map by commit; absent, the base's map keeps the tests under `test/`. */
  maps?: Readonly<Record<string, MapRead>>;
  /** The test map reader itself, in place of `maps`. */
  mapAt?: ReadTestMapAt;
  /** The files at the attempt's branch, by path: what `ls-tree` lists and `cat-file` reads. */
  tip?: Readonly<Record<string, readonly string[]>>;
  /** The files where the proven step started, by path: what `ls-tree` lists at `gaugeStart`. */
  before?: Readonly<Record<string, readonly string[]>>;
  /** The files `ls-tree` lists at another commit, by commit, in place of `before` and `tip`. */
  listings?: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  /** The diff of the attempt's own change: every range but the proven step's. */
  changed?: string;
  /** What rev-list lists of the attempt's commits: none, so its change is one stretch. */
  revList?: string;
  /** Whose case rule the guard matches the map's globs by. */
  platform?: NodeJS.Platform;
  /** The commits that are no ancestor of the attempt's branch: every other commit is one. */
  offLine?: readonly string[];
  /** The refs the cleanup removed: git cannot read a revision that names one, as in a clone after it. */
  gone?: readonly string[];
  /** Commits on one line, oldest first: a pair on it is answered by its order, as git answers a line. */
  history?: readonly string[];
  /**
   * Git fails for a question about a commit that is no branch of the attempt, as the placing of
   * the proven step's rounds asks it; the base merges' questions, about the branch, it answers.
   */
  cannotPlace?: boolean;
  /** The first `times` calls of git's `command` (an argument it is given) are killed at their deadline. */
  timesOut?: { command: string; times: number };
} = {}) => {
  const mapReads: [string, string][] = [];
  const calls: { cwd: string; args: readonly string[]; options?: GitOptions }[] = [];
  let timedOutCalls = 0;
  const git: Git =
    gitOverride ??
    ((cwd, args, options) => {
      calls.push({ cwd, args, ...(options === undefined ? {} : { options }) });
      if (timesOut !== undefined && args.includes(timesOut.command)) {
        if (timedOutCalls < timesOut.times) {
          timedOutCalls += 1;
          return Promise.resolve(timedOut);
        }
      }
      const missing = args.find((arg) => gone.includes(arg));
      if (missing !== undefined) {
        return Promise.resolve({
          code: 128,
          stdout: '',
          stderr: `fatal: bad revision '${missing}'\n`,
        });
      }
      if (args.includes('ls-tree')) {
        const end = args.indexOf('--');
        const commit = args[end - 1] ?? '';
        const started = commit === gaugeStart;
        const files = listings[commit] ?? (started ? before : tip);
        const listed = args.slice(end + 1).filter((path) => files[path] !== undefined);
        const at = started ? 'c' : 'b';
        return Promise.resolve(
          ok(listed.map((path) => `100644 blob ${blobOf(path, at)}\t${path}\0`).join('')),
        );
      }
      if (args.includes('rev-list')) return Promise.resolve(ok(revList));
      if (args[0] === 'merge-base') {
        if (cannotPlace && !args[3]?.startsWith('refs/heads/')) {
          return Promise.resolve({
            code: 128,
            stdout: '',
            stderr: 'fatal: Not a valid commit name\n',
          });
        }
        const older = history.indexOf(args[2] ?? '');
        const newer = history.indexOf(args[3] ?? '');
        if (older !== -1 && newer !== -1) {
          return Promise.resolve({ code: older <= newer ? 0 : 1, stdout: '', stderr: '' });
        }
        // A merge is on the line to the attempt's branch, which holds it; the commit the attempt
        // started at, which the driver recorded before the merge, gets the opposite answer.
        const off = offLine.includes(args[2] ?? '');
        return Promise.resolve({
          code: (args[3] === implementStart ? off : !off) ? 0 : 1,
          stdout: '',
          stderr: '',
        });
      }
      if (args.includes('cat-file')) {
        const found = [
          ...Object.entries(tip).map(([path, lines]) => [blobOf(path), lines] as const),
          ...Object.entries(before).map(([path, lines]) => [blobOf(path, 'c'), lines] as const),
        ].find(([blob]) => args.includes(blob));
        const lines = found?.[1];
        return Promise.resolve(
          lines === undefined
            ? { code: 128, stdout: '', stderr: 'fatal: Not a valid object name\n' }
            : ok(`${lines.join('\n')}\n`),
        );
      }
      const from = args[args.indexOf('--') - 2];
      return Promise.resolve(ok(from === gaugeStart ? gaugeDiff : changed));
    });
  const asked: AttemptRef[] = [];
  const runner = guardTests({
    runner: fakeBrewerRunner(() => behaviour),
    state: () => fold(events),
    protects: (attempt) => {
      asked.push(attempt);
      return protects ?? undefined;
    },
    git,
    clone: (repo) => (repo === 'acme/api' ? clone : join('/work', 'other')),
    testMap:
      mapAt ??
      ((repo: string, commit: string) => {
        mapReads.push([repo, commit]);
        return Promise.resolve((maps ?? { [gaugeStart]: mapOf('test/**') })[commit] ?? none);
      }),
    platform,
  });
  return { calls, asked, runner, mapReads };
};

describe('guardTests (ADR 0078)', () => {
  it('stops a brewer that weakens an assertion of the red tests (done when, #176)', async () => {
    const { calls, runner } = setup();
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason:
        'the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, test/add.test.mjs: assert.equal(add(1, 2), 3);',
    });
    const flags =
      '-c core.quotePath=false diff --no-color --no-ext-diff --no-textconv --text --no-renames --unified=0 --src-prefix=a/ --dst-prefix=b/';
    // In the clone, never the attempt's worktree, whose .git file its brewer can rewrite: the
    // proven step's commits, then its test file at the attempt's branch, which the task tree
    // carries on whatever HEAD is.
    assert.ok(calls.every(({ cwd }) => cwd === clone));
    assert.deepEqual(calls.map(({ args }) => args.join(' ')).slice(0, 2), [
      `${flags} ${gaugeStart} ${gaugeTip} --`,
      '--literal-pathspecs ls-tree -z --full-tree refs/heads/foedrum/12-1/implement/1 -- test/add.test.mjs',
    ]);
    // A large but ordinary change still reads: past the runner's default 4 MiB.
    assert.equal(calls[0]?.options?.maxOutputBytes, 16 * 1024 * 1024);
  });

  it('reads the worktree and branch a resumed attempt ran in, for its own and the proven step (#327, ADR 0117)', async () => {
    const claude = { version: '2.1.301', model: 'claude-sonnet-5-5' };
    const crashed = { kind: 'failed', retryable: true, reason: 'claude crashed' } as const;
    const session = (stepId: string) => ({
      id: `${stepId}-session`,
      agent: 'claude_sub',
      worktree: join(root, stepId, '1'),
    });
    /** Attempt 1 of `stepId` crashed; attempt 2 resumed its session, with no worktree of its own. */
    const resumedOnce = (stepId: string, start: string): Event[] => {
      const at = (attempt: number) => ({ batchId: '12-1', stepId, attempt });
      return [
        eventBuilders['step.scheduled']({ ...at(1), deadlineAt }),
        eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          ...at(1),
          session: session(stepId),
          worktree: worktree(stepId, start),
        }),
        eventBuilders['step.finished']({
          at: '2026-10-15T12:00:00.000Z',
          ...at(1),
          outcome: crashed,
          claude,
        }),
        eventBuilders['step.scheduled']({ ...at(2), deadlineAt, retry: true }),
        eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          ...at(2),
          session: { ...session(stepId), resumes: `${stepId}-session` },
        }),
      ];
    };
    const events: Event[] = [
      ...ordered,
      ...resumedOnce('gauge', gaugeStart),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'gauge',
        attempt: 2,
        outcome: { kind: 'succeeded', output: null },
        claude,
        tip: gaugeTip,
      }),
      ...resumedOnce('implement', implementStart),
    ];
    const { calls, runner } = setup({ events });
    const end = await runner.start({ ref: { ...ref, attempt: 2 }, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'failed');
    // The branch of the attempt that made each worktree.
    const [proven, tip] = calls.map(({ args }) => args.join(' '));
    assert.match(proven ?? '', / -- *$/);
    assert.ok(proven?.includes(`${gaugeStart} ${gaugeTip} --`), proven);
    assert.ok(
      tip?.includes(' ls-tree ') && tip.includes('refs/heads/foedrum/12-1/implement/1 '),
      tip,
    );
  });

  it("reads the red tests from the tip recorded when the Gauger finished, once the cleanup removed its attempts' branches (#1253, ADR 0478)", async () => {
    const gone = [1, 2, 3].map((attempt) => `refs/heads/foedrum/12-1/gauge/${attempt}`);
    const { calls, runner } = setup({ gone });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason:
        'the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, test/add.test.mjs: assert.equal(add(1, 2), 3);',
    });
    assert.ok(calls.some(({ args }) => args.includes(gaugeTip)));
  });

  it('lets through a brewer that leaves the red tests as they were (done when, #176)', async () => {
    const { runner } = setup({ tip: tips.kept });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
  });

  it('names how many more lines changed after the first', async () => {
    const { runner } = setup({ tip: { 'test/add.test.mjs': ['});'] } });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(
      end.ending.kind === 'failed' && end.ending.reason,
      "the guard testsUnchanged: the attempt changed or removed 2 lines of the tests of step gauge, test/add.test.mjs: test('adds two numbers', () => { (and 1 more)",
    );
  });

  it("lets dry-hop's polish change and remove a base test file that nip's Cellarman may not (ADR 1510)", async () => {
    // What the driver's `protects` gives an attempt: the red proof's step, when the attempt's
    // brewer names the guard and its recipe has a red proof (driver-wiring).
    const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
    assert.ok(loaded.valid);
    // Whether it binds is the recipe's; which step it keeps is the fixture's, its gauge.
    const protectsFor = (recipe: string, step: string) =>
      loaded.brewers.find(recipe, step)?.brewer.guards.includes('testsUnchanged') === true &&
      loaded.checks.redProof(recipe) !== undefined
        ? 'gauge'
        : null;
    // The fixture's attempt changes a line of the base's test file and removes its last line.
    const removed = { 'test/add.test.mjs': ['});'] };
    const polish = setup({ protects: protectsFor('dry-hop', 'polish'), tip: removed });
    assert.equal(
      (await polish.runner.start({ ref, limits: defaultLimits }).ended).ending.kind,
      'succeeded',
    );
    const cellarman = setup({ protects: protectsFor('pint', 'implement'), tip: removed });
    assert.equal(
      (await cellarman.runner.start({ ref, limits: defaultLimits }).ended).ending.kind,
      'failed',
    );
  });

  it('reads nothing for a step without the guard, or an attempt that did not succeed', async () => {
    const unguarded = setup({ protects: null });
    const end = await unguarded.runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
    assert.deepEqual(unguarded.asked, [ref]);
    assert.deepEqual(unguarded.calls, []);

    const failed = setup({ behaviour: behave.fail(true) });
    const ended = await failed.runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(ended.ending.kind, 'failed');
    assert.deepEqual(failed.calls, []);
  });

  it('reads nothing for an attempt blocked on the environment, which no findings route sends back: regression test', async () => {
    const { calls, runner } = setup({ behaviour: behave.blocked('environment', 'No network') });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind === 'blocked' && end.ending.blockerKind, 'environment');
    assert.deepEqual(calls, []);
  });

  it('reads nothing for a step without the guard whose attempt is blocked on findings: regression test', async () => {
    const { calls, runner } = setup({
      protects: null,
      behaviour: behave.blocked('findings', 'The test is wrong'),
    });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind === 'blocked' && end.ending.blockerKind, 'findings');
    assert.deepEqual(calls, []);
  });

  it('has nothing to guard when the proven step never succeeded, as when the batch skipped it', async () => {
    const { calls, runner } = setup({ events: [...ordered, ...implementing] });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
    assert.deepEqual(calls, []);
  });

  it('is blocked on the environment when git cannot read the commits', async () => {
    const { runner } = setup({
      git: () => Promise.resolve({ code: 128, stdout: '', stderr: 'fatal: bad object HEAD\n' }),
    });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'the guard testsUnchanged cannot read the commits of step implement: fatal: bad object HEAD',
    });
  });

  it('reports progress while it reads, so the lease holds, and stopping it cancels the attempt', async () => {
    let release: (result: GitResult) => void = () => {};
    let signal: AbortSignal | undefined;
    const git: Git = (_cwd, _args, options) => {
      signal = options?.signal;
      return new Promise((resolve) => {
        release = resolve;
        options?.signal?.addEventListener('abort', () =>
          resolve({ code: null, stdout: '', stderr: '' }),
        );
      });
    };
    const { runner } = setup({ git });
    const running = runner.start({ ref, limits: defaultLimits });
    // The fake brewer settles on the next turn, then the guard calls git.
    while (signal === undefined) await new Promise((resolve) => setImmediate(resolve));
    assert.notEqual(runner.progress(ref), undefined);
    running.stop();
    const end = await running.ended;
    assert.equal(signal.aborted, true);
    assert.deepEqual(end.ending, { kind: 'cancelled' });
    assert.equal(runner.progress(ref), undefined);
    release(ok(''));
  });
});

describe('guardTests: a git read that times out (#1911)', () => {
  /** How the guard ends the Cellarman's attempt, and what it asked git. */
  const guarded = async (options: Parameters<typeof setup>[0]) => {
    const { calls, runner } = setup(options);
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    return { ending: end.ending, calls };
  };
  const asking = (calls: readonly { args: readonly string[] }[], command: string) =>
    calls.filter(({ args }) => args.includes(command)).length;

  const cases = [
    { tests: 'weakened', tip: tips.weakened, commands: ['diff', 'ls-tree', 'cat-file'] },
    { tests: 'kept', tip: tips.kept, commands: ['diff', 'ls-tree', 'cat-file', 'rev-list'] },
  ];
  for (const { tests, tip, commands } of cases) {
    for (const command of commands) {
      it(`reads again a git ${command} that timed out, and ends as it would have without the timeout (${tests} tests)`, async () => {
        const without = await guarded({ tip });
        // The read is one the guard makes on this path at all.
        assert.ok(asking(without.calls, command) > 0, `no ${command} read`);
        const timed = await guarded({ tip, timesOut: { command, times: 1 } });
        assert.deepEqual(timed.ending, without.ending);
        assert.ok(asking(timed.calls, command) > asking(without.calls, command));
      });
    }
  }

  it('reads again after each of several timeouts, and ends as it would have without them', async () => {
    const without = await guarded({ tip: tips.weakened });
    const timed = await guarded({ tip: tips.weakened, timesOut: { command: 'ls-tree', times: 2 } });
    assert.deepEqual(timed.ending, without.ending);
  });

  it("is blocked on the environment, with git's reason, when a read keeps timing out: regression test", async () => {
    const { ending } = await guarded({
      tip: tips.weakened,
      timesOut: { command: 'ls-tree', times: Number.POSITIVE_INFINITY },
    });
    assert.deepEqual(ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'the guard testsUnchanged cannot read the commits of step implement: git timed out after 10000 ms',
    });
  });

  it('reads a read that keeps timing out again, and then stops within a limit', async () => {
    const { calls } = await guarded({
      tip: tips.weakened,
      timesOut: { command: 'ls-tree', times: Number.POSITIVE_INFINITY },
    });
    const reads = asking(calls, 'ls-tree');
    assert.ok(reads >= 2, `read ${reads} time(s)`);
    assert.ok(reads <= 10, `read ${reads} times`);
  });

  it('reads a read that failed for another reason once: regression test', async () => {
    const tipRef = 'refs/heads/foedrum/12-1/implement/1';
    const { ending, calls } = await guarded({ gone: [tipRef] });
    assert.deepEqual(ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `the guard testsUnchanged cannot read the commits of step implement: fatal: bad revision '${tipRef}'`,
    });
    assert.equal(asking(calls, 'ls-tree'), 1);
  });

  it('cancels the attempt, and reads nothing again, when it is stopped as a read times out: regression test', async () => {
    let stop = () => {};
    const asked: string[] = [];
    const git: Git = (_cwd, args) => {
      asked.push(args.join(' '));
      stop();
      return Promise.resolve(timedOut);
    };
    const { runner } = setup({ git });
    const running = runner.start({ ref, limits: defaultLimits });
    stop = () => running.stop();
    const end = await running.ended;
    assert.deepEqual(end.ending, { kind: 'cancelled' });
    assert.equal(asked.length, 1);
  });
});

describe('guardTests: a Gauger of several rounds with the Cellarman between them', () => {
  const secondTip = 'e'.repeat(40);
  /** Where the Cellarman's first attempt ended, and the Gauger's second round started. */
  const codeAt = 'f'.repeat(40);
  const second: AttemptRef = { ...ref, attempt: 2 };
  const at = '2026-10-15T12:00:00.000Z';
  const attemptTwo = (stepId: string, commit: string) => ({
    ...worktree(stepId, commit),
    path: join(root, stepId, '2'),
    branch: `foedrum/12-1/${stepId}/2`,
  });
  /** The Gauger's round 1, the Cellarman's attempt 1, the round 2 it sent back, and attempt 2 of the Cellarman. */
  const rounds: Event[] = [
    ...ordered,
    ...gauged,
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({ at, ...ref, worktree: worktree('implement', gaugeTip) }),
    eventBuilders['step.finished']({
      at,
      ...ref,
      outcome: { kind: 'succeeded', output: null },
      tip: codeAt,
    }),
    eventBuilders['step.scheduled']({
      batchId: '12-1',
      stepId: 'gauge',
      attempt: 2,
      deadlineAt,
      route: { from: 'implement', why: 'findings' },
    }),
    eventBuilders['step.started']({
      at,
      batchId: '12-1',
      stepId: 'gauge',
      attempt: 2,
      worktree: attemptTwo('gauge', codeAt),
    }),
    eventBuilders['step.finished']({
      at,
      batchId: '12-1',
      stepId: 'gauge',
      attempt: 2,
      outcome: { kind: 'succeeded', output: null },
      tip: secondTip,
    }),
    eventBuilders['step.scheduled']({ ...second, deadlineAt }),
    eventBuilders['step.started']({ at, ...second, worktree: attemptTwo('implement', secondTip) }),
  ];
  const rangesOf = (calls: readonly { args: readonly string[] }[]): string[] =>
    calls
      .filter(({ args }) => args.includes('diff') && args.at(-1) === '--')
      .map(({ args }) => `${args.at(-3)}..${args.at(-2)}`);

  it("reads each round of the Gauger from where it started to its tip, never across the Cellarman's code between them", async () => {
    const { calls, runner } = setup({ events: rounds, tip: tips.kept });
    const end = await runner.start({ ref: second, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
    const ranges = rangesOf(calls);
    assert.ok(ranges.includes(`${gaugeStart}..${gaugeTip}`));
    assert.ok(ranges.includes(`${codeAt}..${secondTip}`));
    assert.ok(!ranges.includes(`${gaugeStart}..${secondTip}`));
  });

  /** The Gauger's first round, the Cellarman's code, a rewind to the gauge step at its end, and the second round it scheduled. */
  const rewound = (): Event[] => [
    ...ordered,
    ...gauged,
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({ at, ...ref, worktree: worktree('implement', gaugeTip) }),
    eventBuilders['step.finished']({
      at,
      ...ref,
      outcome: { kind: 'succeeded', output: null },
      tip: codeAt,
    }),
    eventBuilders['batch.rewound']({
      batchId: '12-1',
      toStepId: 'gauge',
      by: 'maintainer',
      via: 'terminal',
      shas: { 'acme/api': codeAt },
    }),
    eventBuilders['step.scheduled']({ batchId: '12-1', stepId: 'gauge', attempt: 2, deadlineAt }),
    eventBuilders['step.started']({
      at,
      batchId: '12-1',
      stepId: 'gauge',
      attempt: 2,
      worktree: attemptTwo('gauge', codeAt),
    }),
    eventBuilders['step.finished']({
      at,
      batchId: '12-1',
      stepId: 'gauge',
      attempt: 2,
      outcome: { kind: 'succeeded', output: null },
      tip: secondTip,
    }),
    eventBuilders['step.scheduled']({ ...second, deadlineAt }),
    eventBuilders['step.started']({
      at,
      ...second,
      worktree: attemptTwo('implement', secondTip),
    }),
  ];

  it("reads each round of the Gauger from where it started to its tip when a rewind to the gauge step scheduled the second at the Cellarman's code", async () => {
    const { calls, runner } = setup({
      events: rewound(),
      tip: tips.kept,
      history: [gaugeStart, gaugeTip, codeAt, secondTip],
    });
    const end = await runner.start({ ref: second, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
    const ranges = rangesOf(calls);
    assert.ok(ranges.includes(`${gaugeStart}..${gaugeTip}`));
    assert.ok(ranges.includes(`${codeAt}..${secondTip}`));
    assert.ok(!ranges.includes(`${gaugeStart}..${secondTip}`));
  });

  it('reads the last round whole when a rewind to the Cellarman put the batch in the code it wrote after that round', async () => {
    // The Cellarman's second attempt committed up to `afterAt`; the person rewound to `insideAt`,
    // a commit of it that no attempt started at or recorded as its tip.
    const afterAt = '9'.repeat(40);
    const insideAt = '8'.repeat(40);
    const third: AttemptRef = { ...ref, attempt: 3 };
    const events: Event[] = [
      ...rounds.slice(0, -2),
      eventBuilders['step.scheduled']({ ...second, deadlineAt }),
      eventBuilders['step.started']({
        at,
        ...second,
        worktree: attemptTwo('implement', secondTip),
      }),
      eventBuilders['step.finished']({
        at,
        ...second,
        outcome: { kind: 'succeeded', output: null },
        tip: afterAt,
      }),
      eventBuilders['batch.rewound']({
        batchId: '12-1',
        toStepId: 'implement',
        by: 'maintainer',
        via: 'terminal',
        shas: { 'acme/api': insideAt },
      }),
      eventBuilders['step.scheduled']({ ...third, deadlineAt }),
      eventBuilders['step.started']({
        at,
        ...third,
        worktree: {
          ...worktree('implement', insideAt),
          path: join(root, 'implement', '3'),
          branch: 'foedrum/12-1/implement/3',
        },
      }),
    ];
    const { calls, runner } = setup({
      events,
      tip: tips.kept,
      history: [gaugeStart, gaugeTip, codeAt, secondTip, insideAt, afterAt],
    });
    const end = await runner.start({ ref: third, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
    const ranges = rangesOf(calls);
    assert.ok(ranges.includes(`${gaugeStart}..${gaugeTip}`));
    assert.ok(ranges.includes(`${codeAt}..${secondTip}`));
    assert.ok(!ranges.includes(`${codeAt}..${insideAt}`));
  });

  it("asks again when git's first answer to where the rewind put the batch among the rounds times out, and ends as it would have without the timeout (#1911)", async () => {
    const run = async (timesOut?: { command: string; times: number }) => {
      const { calls, runner } = setup({
        events: rewound(),
        tip: tips.kept,
        history: [gaugeStart, gaugeTip, codeAt, secondTip],
        ...(timesOut === undefined ? {} : { timesOut }),
      });
      const end = await runner.start({ ref: second, limits: defaultLimits }).ended;
      return { ending: end.ending, calls };
    };
    const without = await run();
    const questions = (calls: readonly { args: readonly string[] }[]) =>
      calls.filter(({ args }) => args.includes('--is-ancestor')).length;
    assert.ok(questions(without.calls) > 0, 'the guard asks no ancestry question here');
    const timed = await run({ command: '--is-ancestor', times: 1 });
    assert.deepEqual(timed.ending, without.ending);
    assert.ok(questions(timed.calls) > questions(without.calls));
  });

  it('is blocked on the environment when git cannot tell where the rewind put the batch among the rounds', async () => {
    const { runner } = setup({
      events: rewound(),
      tip: tips.kept,
      cannotPlace: true,
    });
    const end = await runner.start({ ref: second, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'blocked');
    assert.ok(end.ending.kind === 'blocked');
    assert.equal(end.ending.blockerKind, 'environment');
    assert.match(
      end.ending.summary,
      /^the guard testsUnchanged cannot read the commits of step implement: .*Not a valid commit name/,
    );
  });

  it('is blocked on the environment when git cannot read a round of the Gauger', async () => {
    const { runner } = setup({ events: rounds, tip: tips.kept, gone: [codeAt] });
    const end = await runner.start({ ref: second, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `the guard testsUnchanged cannot read the commits of step implement: fatal: bad revision '${codeAt}'`,
    });
  });

  // A rewind past commits of the Gauger that no recorded tip ends (#1930): where the Gauger's
  // round ended blocked on its environment, or a stop cancelled it, it recorded none.
  const testFile = 'test/add.test.mjs';
  /** Where the Cellarman's first attempt blocked on its findings, and the Gauger's round 2 started. */
  const blockedAt = '7'.repeat(40);
  /** Where the Gauger's round 2 left its commits, and a rewind to the Cellarman put the batch. */
  const putAt = '6'.repeat(40);
  /** The tip of the Gauger's round 3, which a rewind to the gauge step at `putAt` scheduled. */
  const roundThreeTip = '5'.repeat(40);
  const after: AttemptRef = { ...ref, attempt: 2 };
  const afterBranch = 'refs/heads/foedrum/12-1/implement/2';
  const attemptOf = (stepId: string, attempt: number, commit: string) => ({
    ...worktree(stepId, commit),
    path: join(root, stepId, String(attempt)),
    branch: `foedrum/12-1/${stepId}/${attempt}`,
  });
  /** How round 2 of the Gauger ended: which of its ends record no tip, and the one that does. */
  const ends = {
    environment: {
      outcome: {
        kind: 'failed',
        retryable: false,
        reason: `${blockedBy('environment')}no network`,
      },
    },
    cancelled: { outcome: { kind: 'cancelled' } },
    findings: {
      outcome: {
        kind: 'failed',
        retryable: false,
        reason: `${blockedBy('findings')}test is wrong`,
      },
      tip: putAt,
    },
  } satisfies Record<string, { outcome: StepOutcome; tip?: string }>;

  /**
   * The Gauger's round 1 (tip A), the Cellarman's attempt 1 that ended blocked on its findings at
   * B, the Gauger's round 2 from B that ended as `roundTwo` says, a rewind to the Cellarman that
   * put the batch at `put`, and the Cellarman's attempt 2 from there.
   */
  const beforeRewind = (roundTwo: { outcome: StepOutcome; tip?: string }): Event[] => [
    ...ordered,
    ...gauged,
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({ at, ...ref, worktree: worktree('implement', gaugeTip) }),
    eventBuilders['step.finished']({
      at,
      ...ref,
      outcome: {
        kind: 'failed',
        retryable: false,
        reason: `${blockedBy('findings')}test is wrong`,
      },
      tip: blockedAt,
    }),
    eventBuilders['step.scheduled']({
      batchId: '12-1',
      stepId: 'gauge',
      attempt: 2,
      deadlineAt,
      route: { from: 'implement', why: 'findings' },
    }),
    eventBuilders['step.started']({
      at,
      batchId: '12-1',
      stepId: 'gauge',
      attempt: 2,
      worktree: attemptOf('gauge', 2, blockedAt),
    }),
    eventBuilders['step.finished']({
      at,
      batchId: '12-1',
      stepId: 'gauge',
      attempt: 2,
      ...roundTwo,
    }),
  ];
  const rewoundPast = (roundTwo: { outcome: StepOutcome; tip?: string }, put = putAt): Event[] => [
    ...beforeRewind(roundTwo),
    eventBuilders['batch.rewound']({
      batchId: '12-1',
      toStepId: 'implement',
      by: 'maintainer',
      via: 'terminal',
      shas: { 'acme/api': put },
    }),
    eventBuilders['step.scheduled']({ ...after, deadlineAt }),
    eventBuilders['step.started']({ at, ...after, worktree: attemptOf('implement', 2, put) }),
  ];
  /**
   * The same rounds, then a rewind to the gauge step at C (`putAt`): round 3 of the Gauger from
   * there, which succeeded with the tip `roundThreeTip`, and the Cellarman's attempt 2 from it.
   */
  const rewoundToGauge = (roundTwo: { outcome: StepOutcome; tip?: string }): Event[] => [
    ...beforeRewind(roundTwo),
    eventBuilders['batch.rewound']({
      batchId: '12-1',
      toStepId: 'gauge',
      by: 'maintainer',
      via: 'terminal',
      shas: { 'acme/api': putAt },
    }),
    eventBuilders['step.scheduled']({ batchId: '12-1', stepId: 'gauge', attempt: 3, deadlineAt }),
    eventBuilders['step.started']({
      at,
      batchId: '12-1',
      stepId: 'gauge',
      attempt: 3,
      worktree: attemptOf('gauge', 3, putAt),
    }),
    eventBuilders['step.finished']({
      at,
      batchId: '12-1',
      stepId: 'gauge',
      attempt: 3,
      outcome: { kind: 'succeeded', output: null },
      tip: roundThreeTip,
    }),
    eventBuilders['step.scheduled']({ ...after, deadlineAt }),
    eventBuilders['step.started']({
      at,
      ...after,
      worktree: attemptOf('implement', 2, roundThreeTip),
    }),
  ];

  /**
   * A git whose one test file holds, at each commit of the line, the lines the Gauger left there:
   * `x:1` at the end of round 1 and at the Cellarman's blocked attempt, `x:2` where round 2 changed
   * it. Every diff it answers is that of the two commits it is asked for, so the guard may read
   * the Gauger's commits in any ranges. The Cellarman's attempt 2 left `atTip` in the file.
   */
  const gitOfLine = (atTip: readonly string[]) => {
    const line = [gaugeStart, gaugeTip, blockedAt, putAt, roundThreeTip, afterBranch];
    const held: Record<string, readonly string[]> = {
      [gaugeStart]: [],
      [gaugeTip]: ['x:1'],
      [blockedAt]: ['x:1'],
      [putAt]: ['x:2'],
      [roundThreeTip]: ['x:2'],
      [afterBranch]: atTip,
    };
    const blobOf = (commit: string) => line.indexOf(commit).toString(16).padStart(40, '0');
    const calls: (readonly string[])[] = [];
    const git: Git = (_cwd, args) => {
      calls.push(args);
      const end = args.indexOf('--');
      if (args.includes('ls-tree')) {
        const commit = args[end - 1] ?? '';
        const listed = (held[commit] ?? []).length > 0 && args.slice(end + 1).includes(testFile);
        return Promise.resolve(ok(listed ? `100644 blob ${blobOf(commit)}\t${testFile}\0` : ''));
      }
      if (args.includes('cat-file')) {
        const commit = line.find((each) => blobOf(each) === args.at(-1));
        const lines = commit === undefined ? undefined : held[commit];
        return Promise.resolve(
          lines === undefined
            ? { code: 128, stdout: '', stderr: 'fatal: Not a valid object name\n' }
            : ok(`${lines.join('\n')}\n`),
        );
      }
      if (args[0] === 'merge-base') {
        const older = line.indexOf(args[2] ?? '');
        const newer = line.indexOf(args[3] ?? '');
        return Promise.resolve({ code: older <= newer ? 0 : 1, stdout: '', stderr: '' });
      }
      if (args.includes('diff')) {
        const was = held[args[end - 2] ?? ''] ?? [];
        const now = held[args[end - 1] ?? ''] ?? [];
        const removed = was.filter((each) => !now.includes(each));
        const added = now.filter((each) => !was.includes(each));
        if (removed.length === 0 && added.length === 0) return Promise.resolve(ok(''));
        return Promise.resolve(
          ok(
            [
              `diff --git a/${testFile} b/${testFile}`,
              was.length === 0 ? '--- /dev/null' : `--- a/${testFile}`,
              `+++ b/${testFile}`,
              `@@ -1,${removed.length} +1,${added.length} @@`,
              ...removed.map((each) => `-${each}`),
              ...added.map((each) => `+${each}`),
              '',
            ].join('\n'),
          ),
        );
      }
      return Promise.resolve(ok(''));
    };
    return { git, calls };
  };
  /** Whether the guard read the test file at the Cellarman's branch, so it ran on the tree it judges. */
  const readTheTip = (calls: readonly (readonly string[])[]) =>
    calls.some((args) => args.includes('ls-tree') && args.includes(afterBranch));

  it("keeps the Gauger's lines as they stand where a rewind put the batch, past a blocked gauge round that recorded no tip", async () => {
    const { git, calls } = gitOfLine(['x:2']);
    const { runner } = setup({ events: rewoundPast(ends.environment), git });
    const end = await runner.start({ ref: after, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
    assert.ok(readTheTip(calls), 'the guard did not read the Cellarman branch');
  });

  it("keeps the Gauger's lines as they stand where a rewind put the batch, past a gauge round a stop cancelled before it recorded a tip", async () => {
    const { git, calls } = gitOfLine(['x:2']);
    const { runner } = setup({ events: rewoundPast(ends.cancelled), git });
    const end = await runner.start({ ref: after, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
    assert.ok(readTheTip(calls), 'the guard did not read the Cellarman branch');
  });

  it("keeps the Gauger's lines as they stand where a rewind put the batch, past a gauge round blocked on findings that recorded its tip", async () => {
    const { git, calls } = gitOfLine(['x:2']);
    const { runner } = setup({ events: rewoundPast(ends.findings), git });
    const end = await runner.start({ ref: after, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
    assert.ok(readTheTip(calls), 'the guard did not read the Cellarman branch');
  });

  it("keeps the Gauger's lines as they stand where a rewind to the gauge step put the batch, past a blocked gauge round that recorded no tip, once the next round of the Gauger succeeded", async () => {
    const { git, calls } = gitOfLine(['x:2']);
    const { runner } = setup({ events: rewoundToGauge(ends.environment), git });
    const end = await runner.start({ ref: after, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
    assert.ok(readTheTip(calls), 'the guard did not read the Cellarman branch');
  });

  it("refuses a line of the Gauger's that a rewind to the gauge step past a round with no tip put in the file, when the attempt then removes it", async () => {
    const { git } = gitOfLine(['x:1']);
    const { runner } = setup({ events: rewoundToGauge(ends.environment), git });
    const end = await runner.start({ ref: after, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason: `the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, ${testFile}: x:2`,
    });
  });

  it("refuses a line of the Gauger's that a rewind past a round with no tip put in the file, when the attempt then removes it", async () => {
    // The file the Cellarman leaves holds round 1's `x:1` again and lacks round 2's `x:2`.
    const { git } = gitOfLine(['x:1']);
    const { runner } = setup({ events: rewoundPast(ends.environment), git });
    const end = await runner.start({ ref: after, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason: `the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, ${testFile}: x:2`,
    });
  });

  it("refuses a line of the Gauger's last recorded round when a rewind put the batch at its tip and the attempt removed it: regression test", async () => {
    const { git } = gitOfLine(['x:3']);
    const { runner } = setup({ events: rewoundPast(ends.environment, gaugeTip), git });
    const end = await runner.start({ ref: after, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason: `the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, ${testFile}: x:1`,
    });
  });
});

describe('guardTests: the test map (ADR 0274)', () => {
  const failedOn = (line: string) => ({
    kind: 'failed',
    retryable: true,
    reason: `the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, test/add.test.mjs: ${line}`,
  });

  it("keeps every line the red step added to a separate test file of the base's map", async () => {
    const maps = { [gaugeStart]: mapOf('test/**') };
    const { runner, mapReads } = setup({ maps, tip: tips.closing });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, failedOn('});'));
    // The base's map, where the batch started, and the map the proven step committed.
    assert.deepEqual(mapReads, [
      ['acme/api', gaugeStart],
      ['acme/api', gaugeTip],
    ]);
  });

  it("guards a test file only the proven step's map lists", async () => {
    const maps = { [gaugeTip]: mapOf('test/**') };
    const { runner } = setup({ maps, tip: tips.closing });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, failedOn('});'));
  });

  it('leaves a file in no test area of the map unguarded', async () => {
    const maps = { [gaugeStart]: mapOf('spec/**') };
    const { runner } = setup({ maps });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
  });

  it("reads each guarded test file at the attempt's branch in the clone, and a file it removed loses every line", async () => {
    const maps = { [gaugeStart]: mapOf('test/**') };
    const { runner, calls } = setup({ maps, tip: {} });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(
      end.ending.kind === 'failed' && end.ending.reason,
      "the guard testsUnchanged: the attempt changed or removed 3 lines of the tests of step gauge, test/add.test.mjs: test('adds two numbers', () => { (and 2 more)",
    );
    const listed = calls.find(({ args }) => args.includes('ls-tree'));
    assert.deepEqual(listed && [listed.cwd, listed.args.slice(-3)], [
      clone,
      ['refs/heads/foedrum/12-1/implement/1', '--', 'test/add.test.mjs'],
    ]);
    assert.equal(
      calls.some(({ args }) => args.includes('cat-file')),
      false,
    );
  });

  it('keeps a red line a later step removed a copy of, while the tip still holds it', async () => {
    const maps = { [gaugeStart]: mapOf('test/**') };
    const kept = setup({ maps, tip: tips.kept });
    const end = await kept.runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
    // The tip's text is read by the object `ls-tree` named, with the diff's bounds.
    const read = kept.calls.find(({ args }) => args.includes('cat-file'));
    assert.deepEqual(read?.args, ['cat-file', 'blob', blobOf('test/add.test.mjs')]);
    assert.equal(read?.options?.maxOutputBytes, 16 * 1024 * 1024);
  });

  it('refuses a removed red line that the file held before the red step too', async () => {
    const maps = { [gaugeStart]: mapOf('test/**') };
    // An older test with the same assertion was there where the Gauger started.
    const older = "test('adds once more', () => assert.equal(add(1, 2), 3));";
    const assertion = '  assert.equal(add(1, 2), 3);';
    const { runner, calls } = setup({
      maps,
      before: { 'test/add.test.mjs': [assertion, older] },
      tip: {
        'test/add.test.mjs': [assertion, older, ...gaugeLines.filter((l) => l !== assertion)],
      },
    });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, failedOn('assert.equal(add(1, 2), 3);'));
    // Read where the proven step started, as at the attempt's tip, by the same ls-tree.
    assert.deepEqual(
      calls.filter(({ args }) => args.includes('ls-tree')).map(({ args }) => args),
      ['refs/heads/foedrum/12-1/implement/1', gaugeStart].map((at) => [
        '--literal-pathspecs',
        'ls-tree',
        '-z',
        '--full-tree',
        at,
        '--',
        'test/add.test.mjs',
      ]),
    );
  });

  it('is blocked on the environment when a test file cannot be read at the tip', async () => {
    const maps = { [gaugeStart]: mapOf('test/**') };
    const git: Git = (_cwd, args) =>
      Promise.resolve(
        args.includes('ls-tree')
          ? { code: 128, stdout: '', stderr: 'fatal: not a tree object\n' }
          : ok(gaugeDiff),
      );
    const { runner } = setup({ maps, git });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'the guard testsUnchanged cannot read the commits of step implement: fatal: not a tree object',
    });
  });

  it('is blocked on the environment when a test map cannot be read', async () => {
    const unreadable: MapRead = { kind: 'unreadable', reason: 'it is not JSONC' };
    for (const commit of [gaugeStart, gaugeTip]) {
      const { runner } = setup({ maps: { [commit]: unreadable } });
      const end = await runner.start({ ref, limits: defaultLimits }).ended;
      assert.deepEqual(
        end.ending,
        {
          kind: 'blocked',
          blockerKind: 'environment',
          summary: `the guard testsUnchanged cannot read the test map of acme/api at ${commit}: it is not JSONC`,
        },
        commit,
      );
    }
  });
});

describe('guardTests: regression tests', () => {
  /** A clone whose ls-tree at the attempt's branch names the red test file and `listed`. */
  const tipGit =
    (listed: string[], read: (blob: string) => GitResult, calls: string[][] = []): Git =>
    (_cwd, args) => {
      calls.push([...args]);
      if (args.includes('ls-tree')) {
        const atTip = args.includes('refs/heads/foedrum/12-1/implement/1');
        const names = atTip ? listed : [];
        return Promise.resolve(
          ok(names.map((path) => `100644 blob ${blobOf(path)}\t${path}\0`).join('')),
        );
      }
      if (args.includes('cat-file')) return Promise.resolve(read(args.at(-1) ?? ''));
      return Promise.resolve(ok(gaugeDiff));
    };

  it('is blocked on the environment when git cannot read a test file it listed at the tip', async () => {
    const maps = { [gaugeStart]: mapOf('test/**') };
    const failed = { code: 128, stdout: '', stderr: 'fatal: unable to read blob\n' };
    const git = tipGit(['test/add.test.mjs'], () => failed);
    const { runner } = setup({ maps, git });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'the guard testsUnchanged cannot read the commits of step implement: fatal: unable to read blob',
    });
  });

  it('reads no file ls-tree lists past the paths it asked for', async () => {
    const maps = { [gaugeStart]: mapOf('test/**') };
    const calls: string[][] = [];
    const text = (lines: readonly string[]) => ok(`${lines.join('\n')}\n`);
    const git = tipGit(
      ['test/add.test.mjs', 'test/other.test.mjs'],
      (blob) => text(blob === blobOf('test/add.test.mjs') ? gaugeLines : ['other']),
      calls,
    );
    const { runner } = setup({ maps, git });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
    assert.deepEqual(
      calls.filter((args) => args.includes('cat-file')),
      [['cat-file', 'blob', blobOf('test/add.test.mjs')]],
    );
  });

  it("matches the map's globs in either case where the platform folds case", async () => {
    const maps = { [gaugeStart]: mapOf('TEST/**') };
    const folding = setup({
      maps,
      platform: 'win32',
      tip: tips.closing,
    });
    const end = await folding.runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(
      end.ending.kind === 'failed' && end.ending.reason,
      'the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, test/add.test.mjs: });',
    );
    const exact = setup({ maps, tip: tips.closing });
    const ended = await exact.runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(ended.ending.kind, 'succeeded');
  });

  it("reads the base's map where the batch's latest merge of the base brought it in (ADR 0164)", async () => {
    const moved = 'd'.repeat(40);
    const merged = eventBuilders['effect.applied']({
      key: effectKey.encode(baseMergeKey(ref)),
      result: { base: moved, merged: 'e'.repeat(40) },
    });
    const events = [...ordered, ...gauged, ...implementing, merged];
    // Only the moved base has the map: read at the batch's start, nothing would be guarded by it.
    const maps = { [moved]: mapOf('test/**') };
    const { runner, mapReads } = setup({
      events,
      maps,
      tip: tips.closing,
    });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(
      end.ending.kind === 'failed' && end.ending.reason,
      'the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, test/add.test.mjs: });',
    );
    assert.deepEqual(mapReads[0], ['acme/api', moved]);
  });

  it("reads the map at where the batch started when the latest merge of the base is not on the attempt's branch (ADR 0452)", async () => {
    const moved = 'd'.repeat(40);
    const mergeCommit = 'e'.repeat(40);
    const merged = eventBuilders['effect.applied']({
      key: effectKey.encode(baseMergeKey(ref)),
      result: { base: moved, merged: mergeCommit },
    });
    // Only the batch's start has the map: read at the merged base, nothing would be guarded by it.
    const { runner, mapReads } = setup({
      events: [...ordered, ...gauged, ...implementing, merged],
      maps: { [gaugeStart]: mapOf('test/**') },
      tip: tips.closing,
      offLine: [mergeCommit],
    });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(
      end.ending.kind === 'failed' && end.ending.reason,
      'the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, test/add.test.mjs: });',
    );
    assert.deepEqual(mapReads[0], ['acme/api', gaugeStart]);
  });

  it("asks git whether the batch's merge of the base is on the line to the attempt's branch, not to the commit it started at: regression test", async () => {
    const moved = 'd'.repeat(40);
    const mergeCommit = 'e'.repeat(40);
    const merged = eventBuilders['effect.applied']({
      key: effectKey.encode(baseMergeKey(ref)),
      result: { base: moved, merged: mergeCommit },
    });
    const { calls, runner } = setup({
      events: [...ordered, ...gauged, ...implementing, merged],
      maps: { [moved]: mapOf('test/**') },
      tip: tips.closing,
    });
    await runner.start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(
      calls.map(({ args }) => args.join(' ')).filter((args) => args.startsWith('merge-base')),
      [`merge-base --is-ancestor ${mergeCommit} refs/heads/foedrum/12-1/implement/1`],
    );
  });

  it("lets no map the proven step committed narrow the base's", async () => {
    const maps = { [gaugeStart]: mapOf('test/**'), [gaugeTip]: mapOf('spec/**') };
    const { runner } = setup({ maps, tip: tips.closing });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(
      end.ending.kind === 'failed' && end.ending.reason,
      'the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, test/add.test.mjs: });',
    );
  });

  it('cancels the attempt when stopped while it reads a test map, and reads no commits', async () => {
    let asked = false;
    const mapAt: ReadTestMapAt = (_repo, _commit, signal) => {
      asked = true;
      // A read asked for once stopped ends at once, as git does on an aborted signal.
      if (signal?.aborted) return Promise.resolve({ kind: 'none' });
      return new Promise((resolve) =>
        signal?.addEventListener('abort', () => resolve({ kind: 'none' })),
      );
    };
    const { runner, calls } = setup({ mapAt });
    const running = runner.start({ ref, limits: defaultLimits });
    while (!asked) await new Promise((resolve) => setImmediate(resolve));
    running.stop();
    const end = await running.ended;
    assert.deepEqual(end.ending, { kind: 'cancelled' });
    assert.deepEqual(calls, []);
  });

  it('blocks the guard on its environment when neither the base nor the proven step has a test map', async () => {
    const maps = { [gaugeStart]: none, [gaugeTip]: none };
    const { runner } = setup({ maps });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'the guard testsUnchanged finds no test map of acme/api where the batch started or at the tip of step gauge (ADR 0297)',
    });
  });

  it('the guard still holds against the Finer', async () => {
    const fineStart = 'f'.repeat(40);
    const fine: AttemptRef = { batchId: '12-1', stepId: 'fine', attempt: 1 };
    const events: Event[] = [
      ...ordered,
      ...gauged,
      eventBuilders['step.scheduled']({ ...fine, deadlineAt }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        ...fine,
        worktree: worktree('fine', fineStart),
      }),
    ];
    const { runner, calls } = setup({ events, maps: { [gaugeStart]: mapOf('test/**') } });
    const end = await runner.start({ ref: fine, limits: defaultLimits }).ended;
    assert.equal(
      end.ending.kind === 'failed' && end.ending.reason,
      'the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, test/add.test.mjs: assert.equal(add(1, 2), 3);',
    );
    // The red test file at the Finer's own branch.
    assert.ok(
      calls.some(
        ({ args }) => args.includes('ls-tree') && args.includes('refs/heads/foedrum/12-1/fine/1'),
      ),
    );
  });
});

describe('guardTests on an attempt blocked on its findings (ADR 1798d)', () => {
  const wrong = behave.blocked('findings', 'The test is wrong');
  const older = 'test/older.test.mjs';

  it('reads what the attempt left and passes a blocked end that kept the red tests, as it was', async () => {
    const { calls, runner } = setup({ behaviour: wrong, tip: tips.kept });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'blocked');
    assert.ok(end.ending.kind === 'blocked');
    assert.equal(end.ending.blockerKind, 'findings');
    assert.equal(end.ending.summary, 'The test is wrong');
    // It read the proven step's commits, then the test file at the attempt's branch, in the clone.
    assert.ok(calls.length > 0);
    assert.ok(calls.every(({ cwd }) => cwd === clone));
    assert.ok(
      calls.some(({ args }) => args.includes('refs/heads/foedrum/12-1/implement/1')),
      calls.map(({ args }) => args.join(' ')).join('\n'),
    );
  });

  it('fails a blocked end whose attempt weakened an assertion of the red tests, for its retry to keep them', async () => {
    const { runner } = setup({ behaviour: wrong, tip: tips.weakened });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason:
        'the guard testsUnchanged: the attempt changed or removed a line of the tests of step gauge, test/add.test.mjs: assert.equal(add(1, 2), 3);',
    });
  });

  it("fails a blocked end whose attempt changed a test file the batch's base holds", async () => {
    const changed = [
      `diff --git a/${older} b/${older}`,
      `--- a/${older}`,
      `+++ b/${older}`,
      '@@ -2 +2 @@',
      '-  assert.equal(add(1, 2), 3);',
      "+  assert.equal(add(1, 2), 'three');",
      '',
    ].join('\n');
    const before = { [older]: ['  assert.equal(add(1, 2), 3);'] };
    const { runner } = setup({ behaviour: wrong, tip: tips.kept, before, changed });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason:
        "the guard testsUnchanged: the attempt changed a test file the batch's base holds, test/older.test.mjs: a test that must change goes back to the Gauger as a finding (ADR 0358)",
    });
  });

  it('is blocked on the environment when git cannot read the commits of a blocked end', async () => {
    const { runner } = setup({
      behaviour: wrong,
      git: () => Promise.resolve({ code: 128, stdout: '', stderr: 'fatal: bad object HEAD\n' }),
    });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'the guard testsUnchanged cannot read the commits of step implement: fatal: bad object HEAD',
    });
  });
});

describe('guardTests on the test files the base holds (ADR 0358)', () => {
  const older = 'test/older.test.mjs';
  /** A diff of the attempt that changes an assertion in each of `paths`. */
  const changing = (...paths: string[]) =>
    paths
      .flatMap((path) => [
        `diff --git a/${path} b/${path}`,
        `--- a/${path}`,
        `+++ b/${path}`,
        '@@ -2 +2 @@',
        '-  assert.equal(add(1, 2), 3);',
        "+  assert.equal(add(1, 2), 'three');",
      ])
      .concat('')
      .join('\n');
  const flags =
    '-c core.quotePath=false diff --no-color --no-ext-diff --no-textconv --text --no-renames --unified=0 --src-prefix=a/ --dst-prefix=b/';

  it("fails an attempt that changed a test file the batch's base holds, naming it", async () => {
    const before = { [older]: ['  assert.equal(add(1, 2), 3);'] };
    const { calls, runner } = setup({ tip: tips.kept, before, changed: changing(older) });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: true,
      reason:
        "the guard testsUnchanged: the attempt changed a test file the batch's base holds, test/older.test.mjs: a test that must change goes back to the Gauger as a finding (ADR 0358)",
    });
    const asked = calls.map(({ args }) => args.join(' '));
    // Its own change, from where it started to its branch, in the clone.
    assert.ok(asked.includes(`${flags} ${implementStart} refs/heads/foedrum/12-1/implement/1 --`));
    assert.ok(
      asked.includes(`--literal-pathspecs ls-tree -z --full-tree ${gaugeStart} -- ${older}`),
    );
    assert.ok(calls.every(({ cwd }) => cwd === clone));
  });

  it('names how many more test files the base holds it changed', async () => {
    const before = { [older]: ['a'], 'test/other.test.mjs': ['b'] };
    const changed = changing(older, 'test/other.test.mjs');
    const { runner } = setup({ tip: tips.kept, before, changed });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(
      end.ending.kind === 'failed' && end.ending.reason,
      "the guard testsUnchanged: the attempt changed 2 test files the batch's base holds, test/older.test.mjs (and 1 more): a test that must change goes back to the Gauger as a finding (ADR 0358)",
    );
  });

  it('lets an attempt change a test file the base does not hold, beside the red tests', async () => {
    const changed = changing('test/new.test.mjs', 'test/add.test.mjs');
    const { calls, runner } = setup({ tip: tips.kept, changed });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
    // It asked the base for them, and the base holds neither.
    const listed = `${gaugeStart} -- test/new.test.mjs test/add.test.mjs`;
    assert.ok(calls.some(({ args }) => args.join(' ').endsWith(listed)));
  });

  it('lets an attempt change code the base holds', async () => {
    const before = { 'src/add.mjs': ['export const add = () => 0;'] };
    const { runner } = setup({ tip: tips.kept, before, changed: changing('src/add.mjs') });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
  });

  it("reads the attempt's change from its start merge, against the moved base (ADR 0244)", async () => {
    const moved = 'd'.repeat(40);
    const mergedAt = 'e'.repeat(40);
    const merged = eventBuilders['effect.applied']({
      key: effectKey.encode(baseMergeKey(ref)),
      result: { base: moved, merged: mergedAt },
    });
    const { calls, runner } = setup({
      events: [...ordered, ...gauged, ...implementing, merged],
      maps: { [moved]: mapOf('test/**') },
      tip: tips.kept,
      listings: { [moved]: { [older]: ['a'] } },
      changed: changing(older),
      revList: `${mergedAt} ${implementStart} ${moved}\n`,
    });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'failed');
    const asked = calls.map(({ args }) => args.join(' '));
    assert.ok(asked.includes(`${flags} ${mergedAt} refs/heads/foedrum/12-1/implement/1 --`));
  });

  it('is blocked on the environment when git cannot read the base', async () => {
    const tipFile = `100644 blob ${blobOf('test/add.test.mjs')}\ttest/add.test.mjs\0`;
    const base: Git = (_cwd, args) => {
      if (args.includes('ls-tree') && args.includes(older)) {
        return Promise.resolve({ code: 128, stdout: '', stderr: 'fatal: not a tree object\n' });
      }
      // Where the proven step started, the red test file was not yet.
      if (args.includes('ls-tree') && args.includes(gaugeStart)) return Promise.resolve(ok(''));
      if (args.includes('ls-tree')) return Promise.resolve(ok(tipFile));
      if (args.includes('cat-file')) return Promise.resolve(ok(`${gaugeLines.join('\n')}\n`));
      const from = args[args.indexOf('--') - 2];
      return Promise.resolve(ok(from === gaugeStart ? gaugeDiff : changing(older)));
    };
    const { runner } = setup({ git: base });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'the guard testsUnchanged cannot read the commits of step implement: fatal: not a tree object',
    });
  });

  it("reads the attempt's change after the merge it concluded, when its start merge kept a conflict (ADR 0244)", async () => {
    const moved = 'd'.repeat(40);
    const concluded = 'f'.repeat(40);
    const kept = eventBuilders['effect.applied']({
      key: effectKey.encode(baseMergeKey(ref)),
      result: {
        base: moved,
        kept: { files: [{ path: 'src/add.mjs', status: 'both modified' }], more: 0 },
      },
    });
    const calls: string[] = [];
    const git: Git = (_cwd, args) => {
      calls.push(args.join(' '));
      if (args.includes('rev-list')) {
        // The brewer's commit after the merge it concluded, then the merge, newest first.
        return Promise.resolve(
          ok(`${'9'.repeat(40)} ${concluded}\n${concluded} ${implementStart} ${moved}\n`),
        );
      }
      if (args.includes('ls-tree') && args.includes(older)) {
        return Promise.resolve(ok(`100644 blob ${blobOf(older, 'c')}\t${older}\0`));
      }
      if (args.includes('ls-tree') && args.includes(gaugeStart)) return Promise.resolve(ok(''));
      if (args.includes('ls-tree')) {
        return Promise.resolve(
          ok(`100644 blob ${blobOf('test/add.test.mjs')}\ttest/add.test.mjs\0`),
        );
      }
      if (args.includes('cat-file')) return Promise.resolve(ok(`${gaugeLines.join('\n')}\n`));
      const from = args[args.indexOf('--') - 2];
      // The moved base changed the older test; the brewer changed only code after the merge.
      if (from === gaugeStart) return Promise.resolve(ok(gaugeDiff));
      return Promise.resolve(ok(from === concluded ? changing('src/add.mjs') : changing(older)));
    };
    const { runner } = setup({ events: [...ordered, ...gauged, ...implementing, kept], git });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
    assert.ok(calls.includes(`${flags} ${concluded} refs/heads/foedrum/12-1/implement/1 --`));
  });

  it('asks the base only for the files the attempt changed in a test area', async () => {
    const before = { [older]: ['a'] };
    const changed = changing('src/add.mjs', older);
    const { calls, runner } = setup({ tip: tips.kept, before, changed });
    await runner.start({ ref, limits: defaultLimits }).ended;
    const listed = calls
      .map(({ args }) => args.join(' '))
      .filter(
        (args) => args.includes(`ls-tree -z --full-tree ${gaugeStart} --`) && args.includes(older),
      );
    assert.deepEqual(listed, [
      `--literal-pathspecs ls-tree -z --full-tree ${gaugeStart} -- ${older}`,
    ]);
  });
});

describe('guardTests after a start merge that kept a conflict (ADR 0358, ADR 0244)', () => {
  const older = 'test/older.test.mjs';
  const moved = 'd'.repeat(40);
  const flags =
    '-c core.quotePath=false diff --no-color --no-ext-diff --no-textconv --text --no-renames --unified=0 --src-prefix=a/ --dst-prefix=b/';
  const kept = eventBuilders['effect.applied']({
    key: effectKey.encode(baseMergeKey(ref)),
    result: {
      base: moved,
      kept: { files: [{ path: 'src/add.mjs', status: 'both modified' }], more: 0 },
    },
  });
  /** A clone whose rev-list answers `revList`, and whose diffs from `from` list `older`. */
  const cloneWith = (revList: GitResult, olderFrom: string) => {
    const calls: string[] = [];
    const git: Git = (_cwd, args) => {
      calls.push(args.join(' '));
      if (args.includes('rev-list')) return Promise.resolve(revList);
      if (args.includes('ls-tree') && args.includes(older)) {
        return Promise.resolve(ok(`100644 blob ${blobOf(older, 'c')}\t${older}\0`));
      }
      if (args.includes('ls-tree') && args.includes(gaugeStart)) return Promise.resolve(ok(''));
      if (args.includes('ls-tree')) {
        const listed = `100644 blob ${blobOf('test/add.test.mjs')}\ttest/add.test.mjs\0`;
        return Promise.resolve(ok(listed));
      }
      if (args.includes('cat-file')) return Promise.resolve(ok(`${gaugeLines.join('\n')}\n`));
      const from = args[args.indexOf('--') - 2];
      if (from === gaugeStart) return Promise.resolve(ok(gaugeDiff));
      const path = from === olderFrom ? older : 'src/add.mjs';
      return Promise.resolve(
        ok(
          [
            `diff --git a/${path} b/${path}`,
            `--- a/${path}`,
            `+++ b/${path}`,
            '@@ -2 +2 @@',
            '-a',
            '+b',
            '',
          ].join('\n'),
        ),
      );
    };
    return { calls, git };
  };
  const events = [...ordered, ...gauged, ...implementing, kept];

  it('reads each stretch between the merges the brewer made, never a merge of its own', async () => {
    const [newer, between, oldest] = ['f'.repeat(40), '9'.repeat(40), 'e'.repeat(40)];
    const listed = `${newer} ${between} ${moved}\n${between} ${oldest}\n${oldest} ${implementStart} ${moved}\n`;
    const { calls, git } = cloneWith(ok(listed), implementStart);
    const { runner } = setup({ events, git });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
    const diffs = calls.filter((call) => call.startsWith(flags) && !call.includes(gaugeStart));
    assert.deepEqual(diffs, [
      `${flags} ${oldest} ${between} --`,
      `${flags} ${newer} refs/heads/foedrum/12-1/implement/1 --`,
    ]);
  });

  // The fake clone shows the older test in every diff read from the start commit: a read of the
  // merge's own range, or of the whole branch, would see the conflict's resolution.
  it("passes an attempt whose merge commit resolves a conflict in an older test file, never reading the merge's own diff", async () => {
    const merge = 'f'.repeat(40);
    const { calls, git } = cloneWith(ok(`${merge} ${implementStart} ${moved}\n`), implementStart);
    const { runner } = setup({ events, git });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
    const diffs = calls.filter((call) => call.startsWith(flags) && !call.includes(gaugeStart));
    assert.deepEqual(diffs, [`${flags} ${merge} refs/heads/foedrum/12-1/implement/1 --`]);
  });

  it('reads the commits the brewer made before a merge, as its own', async () => {
    const [merge, before] = ['f'.repeat(40), 'e'.repeat(40)];
    const listed = `${merge} ${before} ${moved}\n${before} ${implementStart}\n`;
    const { calls, git } = cloneWith(ok(listed), implementStart);
    const { runner } = setup({ events, git });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'failed');
    assert.ok(calls.includes(`${flags} ${implementStart} ${before} --`));
  });

  it("reads a resumed attempt's change after the merge it made, which the ledger keeps under it", async () => {
    const merge = 'f'.repeat(40);
    const session = {
      id: 'implement-session',
      agent: 'claude_sub',
      worktree: join(root, 'implement', '1'),
    };
    const resumed: Event[] = [
      eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        ...ref,
        session,
        worktree: worktree('implement', implementStart),
      }),
      eventBuilders['step.finished']({
        at: '2026-10-15T12:00:00.000Z',
        ...ref,
        outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
        claude: { version: '2.1.301', model: 'claude-sonnet-5-5' },
      }),
      eventBuilders['step.scheduled']({ ...ref, attempt: 2, deadlineAt, retry: true }),
      eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        ...ref,
        attempt: 2,
        session: { ...session, resumes: session.id },
      }),
      eventBuilders['effect.applied']({
        key: effectKey.encode(baseMergeKey({ ...ref, attempt: 2 })),
        result: { base: moved, merged: merge },
      }),
    ];
    const { git } = cloneWith(ok(`${merge} ${implementStart} ${moved}\n`), implementStart);
    const maps = { [moved]: mapOf('test/**') };
    const { runner } = setup({ events: [...ordered, ...gauged, ...resumed], git, maps });
    const end = await runner.start({ ref: { ...ref, attempt: 2 }, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'succeeded');
  });

  it('reads the change from where the attempt started when no commit merged the moved base', async () => {
    const { calls, git } = cloneWith(ok(`${'9'.repeat(40)} ${implementStart}\n`), implementStart);
    const { runner } = setup({ events, git });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.equal(end.ending.kind, 'failed');
    assert.ok(calls.includes(`${flags} ${implementStart} refs/heads/foedrum/12-1/implement/1 --`));
  });

  it('is blocked on the environment when git cannot list the commits', async () => {
    const failed = { code: 128, stdout: '', stderr: 'fatal: bad revision\n' };
    const { git } = cloneWith(failed, implementStart);
    const { runner } = setup({ events, git });
    const end = await runner.start({ ref, limits: defaultLimits }).ended;
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'the guard testsUnchanged cannot read the commits of step implement: fatal: bad revision',
    });
  });
});
