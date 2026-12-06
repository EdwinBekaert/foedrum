// The red proof in the check runner (ADR 0017, ADR 0078): it runs the repository's test check in
// the attempt's worktree, reads the structured test report, never the exit code, and the tests the
// proven step committed from git, through an injected process runner and git (ADR 0021).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { OutDocRead } from '../../src/brewers/claude-runner.ts';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { RepositoryChecks } from '../../src/checks/gravity.ts';
import type { ReportFiles } from '../../src/checks/module-reports.ts';
import type { ManifestFreshness, MapRead } from '../../src/checks/test-map.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import type { ExecOptions, ExecProcess, ExecResult } from '../../src/platform/processes.ts';
import type { TestReportConfig } from '../../src/schemas/brewery-config.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { CheckRef } from '../../src/schemas/recipe.ts';
import type { TestMapModule } from '../../src/schemas/test-map.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';

const root = join('/work', 'acme.api', 'attempts', '12-1');
const gaugeTree = join(root, 'gauge', '1');
const redTree = join(root, 'red', '1');
const clone = join('/work', 'acme.api', 'clone.git');
const ref = { batchId: '12-1', stepId: 'red', attempt: 1 };
const now = new Date('2026-10-18T12:00:00.000Z');
const deadlineAt = '2026-10-18T12:30:00.000Z';
const gaugeStart = 'a'.repeat(40);
/** The tips the Gauger's attempts recorded when they finished, which its commits end at (ADR 0478). */
const gaugeTip = 'e'.repeat(40);
const secondGaugeTip = 'f'.repeat(40);

const ordered: Event[] = [
  { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt },
  { type: 'batch.recipe_chosen', batchId: '12-1', recipe: 'nip', reason: 'l', source: 'label' },
];
const gauged: Event[] = [
  { type: 'step.scheduled', batchId: '12-1', stepId: 'gauge', attempt: 1, deadlineAt },
  {
    type: 'step.started',
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'gauge',
    attempt: 1,
    worktree: {
      repo: 'acme/api',
      path: gaugeTree,
      branch: 'foedrum/12-1/gauge/1',
      commit: gaugeStart,
    },
  },
  {
    type: 'step.finished',
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'gauge',
    attempt: 1,
    outcome: { kind: 'succeeded', output: null },
    tip: gaugeTip,
  },
];
const redStarted: Event[] = [
  { type: 'step.scheduled', ...ref, deadlineAt },
  {
    type: 'step.started',
    at: '2026-10-15T12:00:00.000Z',
    ...ref,
    worktree: {
      repo: 'acme/api',
      path: redTree,
      branch: 'foedrum/12-1/red/1',
      commit: 'b'.repeat(40),
    },
  },
];

const repository: RepositoryChecks = {
  build: null,
  typecheck: null,
  lint: null,
  format: null,
  test: 'npm test',
};

// The Gauger's commit: a test and a stub that throws.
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

const stubFails = [
  'TAP version 13',
  'not ok 1 - adds two numbers',
  '  ---',
  "  error: 'not implemented'",
  '  ...',
  'ok 2 - subtracts',
  '1..2',
].join('\n');

const compileError = [
  'TAP version 13',
  "# SyntaxError: The requested module '../src/add.mjs' does not provide an export named 'add'",
  'not ok 1 - test/add.test.mjs',
  '  ---',
  "  error: 'test failed'",
  '  ...',
  '1..1',
].join('\n');

const setup = ({
  events = [...ordered, ...gauged, ...redStarted],
  /** `null`: foedrum.jsonc gives the repository none. */
  report = { format: 'tap' } as TestReportConfig | null,
  test = { exitCode: 1, stdout: stubFails } as Partial<ExecResult>,
  diff = { code: 0, stdout: gaugeDiff, stderr: '' } as GitResult,
  files = {} as Record<string, OutDocRead>,
  checks: repositoryChecks = repository,
  /** Why clearing the report fails, when it does. */
  clearFails = undefined as string | undefined,
  platform = 'linux' as NodeJS.Platform,
  /** The repository's setup command, when it has one (ADR 0140). */
  prepare = undefined as string | undefined,
  /** The setup's exit code. */
  prepareExit = 0,
  /** The test map at each commit, when the runner reads maps (ADR 0274). */
  maps = undefined as Record<string, MapRead> | undefined,
  /** Where the repository's map is kept, when the runner is told (ADR 0018). */
  keptIn = undefined as 'repo' | 'brewery' | undefined,
  /** The tip map's manifests against the worktree's files (ADR 0282). */
  manifests = { kind: 'fresh' } as ManifestFreshness,
  /** The paths among the map and its globs that the batch's change touched. */
  touched = [] as string[],
  /** The checks the recipe gives the red proof's step. */
  redChecks = ['test'] as CheckRef[],
  /** The paths each report pattern of the map finds in the worktree, by pattern. */
  found = {} as Record<string, string[]>,
  /** Why a report pattern is refused, by pattern. */
  refusedPatterns = {} as Record<string, string>,
  /** What git lists of the files the batch deleted since its base, NUL-separated, or its failure. */
  deleted = '' as string | GitResult,
  /** What git lists of the files at the base, NUL-separated, or its failure. */
  atBase = '' as string | GitResult,
  /** The worktree's real path: no link leads to it unless the test says so. */
  realPathOf = (path: string) => path,
  /** The report paths that are folders. */
  folders = [] as string[],
  /** The commits that are no ancestor of the step's tip: every other commit is one (ADR 0452). */
  offLine = [] as string[],
} = {}) => {
  const listed = (answer: string | GitResult): GitResult =>
    typeof answer === 'string' ? { code: 0, stdout: answer, stderr: '' } : answer;
  const order: string[] = [];
  const execOptions: ExecOptions[] = [];
  const exec: ExecProcess = (file, _args, options) => {
    execOptions.push(options);
    order.push(`exec ${file} in ${options.cwd}`);
    const stdout = test.stdout ?? '';
    return Promise.resolve({ exitCode: 0, stdout, stderr: '', output: stdout, ...test });
  };
  const git: Git = (cwd, args) => {
    order.push(`git ${args.join(' ')} in ${cwd}`);
    if (args.includes('--diff-filter=D')) return Promise.resolve(listed(deleted));
    if (args[0] === 'ls-tree') return Promise.resolve(listed(atBase));
    if (args[0] === 'merge-base') {
      // A merge is on the line to the step's branch, and to no other head, such as the commit the
      // step started at: that head gets the opposite answer.
      const off = offLine.includes(args[2] ?? '');
      const onLine = args[3] === 'b'.repeat(40) ? off : !off;
      return Promise.resolve({ code: onLine ? 0 : 1, stdout: '', stderr: '' });
    }
    return Promise.resolve(diff);
  };
  const reports: ReportFiles = {
    clear: (file) => {
      order.push(`clear ${file}`);
      if (clearFails !== undefined) throw new Error(clearFails);
    },
    read: (file, inside) => {
      order.push(`read ${file} inside ${inside}`);
      return files[file] ?? { kind: 'missing' };
    },
  };
  const checks: StepChecks = {
    find: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? redChecks : undefined),
    any: () => true,
    proves: (recipe, stepId) => (recipe === 'nip' && stepId === 'red' ? 'gauge' : undefined),
    redProof: (recipe) => (recipe === 'nip' ? { id: 'red', of: 'gauge' } : undefined),
  };
  const runner = createCheckRunner({
    state: () => fold(events),
    checks,
    repositoryChecks: () => repositoryChecks,
    testReport: () => report ?? undefined,
    exec,
    setup: {
      of: () => (prepare === undefined ? undefined : { command: prepare, timeout: '10m' }),
      exec: (file, _args, options) => {
        order.push(`setup ${file} in ${options.cwd}`);
        return Promise.resolve({
          exitCode: prepareExit,
          stdout: '',
          stderr: '',
          output: 'added 1\n',
        });
      },
    },
    git,
    clone: (repo) => (repo === 'acme/api' ? clone : join('/work', 'other')),
    reports,
    env: { base: {}, forced: {} },
    clock: () => now,
    platform,
    ...(maps === undefined
      ? {}
      : {
          testMap: {
            // A branch holds what the commit its attempt started at holds: no merge here (ADR 0452).
            at: async (_repo: string, rev: string) =>
              maps[rev.startsWith('refs/heads/') ? 'b'.repeat(40) : rev] ?? {
                kind: 'none' as const,
              },
            reports: (pattern: string, inside: string) => {
              order.push(`find ${pattern} in ${inside}`);
              const why = refusedPatterns[pattern];
              return why === undefined ? { paths: found[pattern] ?? [] } : { refused: why };
            },
            realPath: realPathOf,
            isFolder: (path: string) => folders.includes(path),
            manifests: async () => manifests,
            touched: async () => ({ paths: touched }),
            ...(keptIn === undefined ? {} : { keptIn: () => keptIn }),
          },
        }),
  });
  const run = () =>
    runner.start({ ref, limits: { outDoc: { file: 'out.md', schema: undefined as never } } }).ended;
  return { order, run, execOptions };
};

const failedWith = (reason: string) => ({ kind: 'failed', retryable: false, reason });

// One module whose run writes its TAP to test.tap, at the base and at the red step's tip (ADR 0274).
const moduleMap: MapRead = {
  kind: 'map',
  map: {
    derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
    modules: [
      {
        name: 'api',
        code: ['src/**'],
        tests: { paths: ['test/**'] },
        testReport: { format: 'tap', path: 'test.tap' },
        coverage: 'none',
      },
    ],
  },
};
const testTap = join(redTree, 'test.tap');
/** The repository's test map, and a run that writes `tap` to its module's report. */
const onMap = (tap = stubFails) => ({
  maps: { [gaugeStart]: moduleMap, ['b'.repeat(40)]: moduleMap },
  found: { 'test.tap': [testTap] },
  files: { [testTap]: { kind: 'text', text: tap } } as Record<string, OutDocRead>,
  test: { exitCode: 1, stdout: '' } as Partial<ExecResult>,
});

describe('createCheckRunner: the red proof (ADR 0078)', () => {
  it("runs the full test, not the repository's testChanged, in a red proof: regression test (ADR 0242)", async () => {
    const checks = { ...repository, testChanged: 'vitest run --changed {base}' };
    const { order, run } = setup({ ...onMap(), checks });
    await run();
    assert.deepEqual(
      order.filter((line) => line.startsWith('exec ')),
      [`exec npm test in ${redTree}`],
    );
  });

  it("runs the repository's setup in the worktree before the red run (ADR 0140)", async () => {
    const { order, run } = setup({ ...onMap(), prepare: 'npm ci' });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(
      order.filter((line) => line.startsWith('setup') || line.startsWith('exec')),
      [`setup npm ci in ${redTree}`, `exec npm test in ${redTree}`],
    );
    assert.deepEqual(
      end.readings?.map((reading) => [reading.result, 'setup' in reading && reading.setup]),
      [
        ['exited', true],
        ['exited', false],
      ],
    );
  });

  it('runs no setup for a red proof that is blocked before its run: no test map (ADR 0140)', async () => {
    const { order, run } = setup({ prepare: 'npm ci', maps: {} });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'recipe nip proves its tests red, which needs a test map of acme/api: commit .foedrum/test-map.jsonc to acme/api, or add a survey step to the recipe (ADR 0297)',
    });
    assert.deepEqual(order, []);
  });

  it("runs no setup when the proven step's commits cannot be read (ADR 0140)", async () => {
    const { order, run } = setup({
      ...onMap(),
      prepare: 'npm ci',
      diff: { code: 128, stdout: '', stderr: 'bad' },
    });
    const end = await run();
    assert.equal(end.ending.kind, 'blocked');
    assert.ok(
      order.every((line) => !line.startsWith('setup')),
      order.join('\n'),
    );
  });

  it("runs the setup after the proven step's commits are read and before the report is cleared (ADR 0140)", async () => {
    const { order, run } = setup({ ...onMap(), prepare: 'npm ci' });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.ok(order[0]?.startsWith('git -c core.quotePath=false diff '), order[0]);
    assert.deepEqual(
      order.filter((line) => !line.startsWith('git')),
      [
        `setup npm ci in ${redTree}`,
        `find test.tap in ${redTree}`,
        `clear ${testTap}`,
        `exec npm test in ${redTree}`,
        `find test.tap in ${redTree}`,
        `read ${testTap} inside ${redTree}`,
      ],
    );
  });

  it('ends a red proof on its environment, clearing and running nothing, when the setup fails (ADR 0140)', async () => {
    const { order, run } = setup({ ...onMap(), prepare: 'npm ci', prepareExit: 1 });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'the setup "npm ci" failed with exit code 1',
    });
    assert.deepEqual(
      order.filter((line) => !line.startsWith('git')),
      [`setup npm ci in ${redTree}`],
    );
    assert.deepEqual(
      end.readings?.map((reading) => 'setup' in reading && reading.setup),
      [true],
    );
  });

  it('says on native Windows that the red run ran unsandboxed (ADR 0076)', async () => {
    const end = await setup({ ...onMap(), platform: 'win32' }).run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(
      end.readings?.map((reading) => 'unsandboxed' in reading && reading.unsandboxed),
      [true],
    );
    const elsewhere = await setup(onMap()).run();
    assert.deepEqual(
      elsewhere.readings?.map((reading) => 'unsandboxed' in reading),
      [false],
    );
  });

  it("reads the proven step's commits from its first attempt's start, after a route sent it back", async () => {
    // The second attempt starts at the first's commits: its own diff would miss the first's tests.
    const again: Event[] = [
      { type: 'step.scheduled', batchId: '12-1', stepId: 'gauge', attempt: 2, deadlineAt },
      {
        type: 'step.started',
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'gauge',
        attempt: 2,
        worktree: {
          repo: 'acme/api',
          path: join(root, 'gauge', '2'),
          branch: 'foedrum/12-1/gauge/2',
          commit: 'd'.repeat(40),
        },
      },
      {
        type: 'step.finished',
        at: '2026-10-15T12:00:00.000Z',
        batchId: '12-1',
        stepId: 'gauge',
        attempt: 2,
        outcome: { kind: 'succeeded', output: null },
        tip: secondGaugeTip,
      },
    ];
    const { order, run } = setup({
      ...onMap(),
      events: [...ordered, ...gauged, ...again, ...redStarted],
    });
    await run();
    assert.match(order[0] ?? '', new RegExp(` ${gaugeStart} ${secondGaugeTip} -- in `));
  });

  it("reads the proven step's commits on the branch of the worktree its resumed attempt ran in (#327, ADR 0117)", async () => {
    const [scheduled, started] = gauged;
    assert.ok(started?.type === 'step.started');
    const gauge = (attempt: number) => ({ batchId: '12-1', stepId: 'gauge', attempt });
    const claude = { version: '2.1.301', model: 'claude-sonnet-5-5' };
    const session = { id: 'gauge-session', worktree: gaugeTree };
    const resumed: Event[] = [
      ...(scheduled === undefined ? [] : [scheduled]),
      { ...started, session },
      {
        type: 'step.finished',
        at: '2026-10-15T12:00:00.000Z',
        ...gauge(1),
        outcome: { kind: 'failed', retryable: true, reason: 'claude crashed' },
        claude,
      },
      { type: 'step.scheduled', ...gauge(2), deadlineAt, retry: true },
      // No worktree of its own: it ran in gauge#1's (ADR 0029).
      {
        type: 'step.started',
        at: '2026-10-15T12:00:00.000Z',
        ...gauge(2),
        session: { ...session, resumes: session.id },
      },
      {
        type: 'step.finished',
        at: '2026-10-15T12:00:00.000Z',
        ...gauge(2),
        outcome: { kind: 'succeeded', output: null },
        claude,
        tip: gaugeTip,
      },
    ];
    const { order, run } = setup({ ...onMap(), events: [...ordered, ...resumed, ...redStarted] });
    await run();
    assert.match(order[0] ?? '', new RegExp(` ${gaugeStart} ${gaugeTip} -- in `));
  });

  it('rejects a red run that fails on a compile error (done when, #176)', async () => {
    const { run } = setup(onMap(compileError));
    const end = await run();
    // The test check's reading is kept on a failed red proof too.
    assert.deepEqual(
      end.readings?.map((reading) => [reading.result, 'exitCode' in reading && reading.exitCode]),
      [['exited', 1]],
    );
    assert.deepEqual(
      end.ending,
      failedWith(
        "the red proof of step gauge failed: the run has a load, compile, import or collection error: SyntaxError: The requested module '../src/add.mjs' does not provide an export named 'add'",
      ),
    );
  });

  it('reads the report, never the exit code: a passing exit proves nothing, a failing one decides nothing', async () => {
    const passing = await setup({ ...onMap(), test: { exitCode: 0, stdout: '' } }).run();
    assert.deepEqual(passing.ending, { kind: 'succeeded', output: null });
    const green = 'ok 1 - adds two numbers\n1..1\n';
    const failing = await setup(onMap(green)).run();
    assert.deepEqual(
      failing.ending,
      failedWith(
        'the red proof of step gauge failed: no test fails, so none shows the behaviour missing',
      ),
    );
  });

  it("ends a red proof whose test run was killed at the step's deadline retryably, never along onFail to the Gauger", async () => {
    const end = await setup({
      ...onMap(),
      test: { exitCode: null, killed: 'timed-out', stdout: '' },
    }).run();
    assert.equal(end.ending.kind, 'failed');
    assert.equal(end.ending.kind === 'failed' && end.ending.retryable, true);
    assert.equal(
      end.ending.kind === 'failed' && end.ending.reason,
      'the check "test" (npm test) did not finish within the step\'s deadline',
    );
  });

  it('ends a red proof whose test run exited with a failing code and a compile error as a failure without a retry: regression test', async () => {
    const end = await setup({ ...onMap(compileError), test: { exitCode: 2, stdout: '' } }).run();
    assert.equal(end.ending.kind, 'failed');
    assert.equal(end.ending.kind === 'failed' && end.ending.retryable, false);
  });

  it('is blocked on the environment, running nothing, when the repository has no test map', async () => {
    const { order, run } = setup();
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'recipe nip proves its tests red, which needs a test map of acme/api: commit .foedrum/test-map.jsonc to acme/api, or add a survey step to the recipe (ADR 0297)',
    });
    assert.deepEqual(order, []);
  });

  it('a red proof whose Brewery keeps no map for the repository is Stuck naming the file', async () => {
    const { order, run } = setup({ maps: {}, keptIn: 'brewery' });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'recipe nip proves its tests red, which needs a test map of acme/api: the Brewery keeps it and has none, so add test-maps/acme/api.jsonc to the Brewery (ADR 0297)',
    });
    assert.deepEqual(order, []);
  });

  it('is blocked on the environment, running nothing, when the repository has no test check', async () => {
    const { order, run } = setup({ ...onMap(), checks: { ...repository, test: null } });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'foedrum.jsonc gives acme/api no test check',
    });
    assert.ok(
      order.every((line) => !line.startsWith('exec')),
      order.join('\n'),
    );
  });

  it('is blocked on a divergence when the proven step has no attempt that succeeded', async () => {
    const { order, run } = setup({ ...onMap(), events: [...ordered, ...redStarted] });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'divergence',
      summary: 'step red proves the tests of step gauge, which has no attempt that succeeded',
    });
    assert.deepEqual(order, []);
  });

  it("is blocked on the environment when git cannot read the proven step's commits", async () => {
    const { order, run } = setup({
      ...onMap(),
      diff: { code: 128, stdout: '', stderr: 'fatal: bad revision\n' },
    });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'the commits of step gauge cannot be read: fatal: bad revision',
    });
    assert.equal(order.length, 1);
  });
});

describe('createCheckRunner: the red proof and the test map (ADR 0274)', () => {
  it('sticks a red proof on its environment for a new module no confirmed line reaches', async () => {
    const module = {
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      coverage: 'none' as const,
    };
    const web = { ...module, name: 'web', testReport: { format: 'tap' as const, path: 'web.tap' } };
    const cli = { ...module, name: 'cli', testReport: { format: 'tap' as const, path: 'cli.tap' } };
    const derivedFrom = { globs: ['**/package.json'], paths: ['package.json'] };
    const maps: Record<string, MapRead> = {
      [gaugeStart]: { kind: 'map', map: { derivedFrom, modules: [web] } },
      ['b'.repeat(40)]: { kind: 'map', map: { derivedFrom, modules: [web, cli] } },
    };
    // The base's module wrote its report, and the new module none.
    const webReport = join(redTree, 'web.tap');
    const wrote = {
      maps,
      found: { 'web.tap': [webReport] },
      files: { [webReport]: { kind: 'text' as const, text: stubFails } },
    };
    const { run } = setup({ ...wrote, test: { exitCode: 0, stdout: '' } });
    const end = await run();
    assert.equal(end.ending.kind, 'blocked');
    assert.match(
      end.ending.kind === 'blocked' ? end.ending.summary : '',
      /^module "cli" of the test map is new in this batch/,
    );
    // A failing run keeps the red proof's own verdict (ADR 0280).
    const failing = setup(wrote);
    assert.deepEqual((await failing.run()).ending, { kind: 'succeeded', output: null });
  });

  it('sends a red proof back along onFail before its run when the batch left the map stale, though its step names no test check: regression test', async () => {
    const derivedFrom = { globs: ['**/package.json'], paths: ['package.json'] };
    const module = {
      name: 'web',
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      testReport: { format: 'tap' as const, path: 'web.tap' },
      coverage: 'none' as const,
    };
    const map: MapRead = { kind: 'map', map: { derivedFrom, modules: [module] } };
    const { order, run } = setup({
      maps: { ['b'.repeat(40)]: map },
      manifests: { kind: 'stale', added: ['api/package.json'], removed: [] },
      touched: ['api/package.json'],
      redChecks: [],
    });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: false,
      reason:
        'the test map of acme/api is stale: its derivedFrom.globs match api/package.json (added); ' +
        'update .foedrum/test-map.jsonc in this change (ADR 0274, ADR 0282)',
    });
    assert.ok(!order.some((line) => line.startsWith('exec')), order.join('\n'));
  });
});

describe('createCheckRunner: the red proof reads every module of the test map (ADR 0274)', () => {
  const derivedFrom = { globs: ['**/package.json'], paths: ['package.json'] };
  const web: TestMapModule = {
    name: 'web',
    code: ['src/**'],
    tests: { paths: ['test/**'] },
    testReport: { format: 'tap', path: 'web/out/*.tap' },
    coverage: { format: 'lcov', path: 'web/lcov.info' },
  };
  const api: TestMapModule = {
    name: 'api',
    code: ['api/src/**'],
    tests: { paths: ['api/test/**'] },
    testReport: { format: 'junit', path: 'api/results.xml' },
    coverage: 'none',
  };
  const mapOf = (...modules: TestMapModule[]): MapRead => ({
    kind: 'map',
    map: { derivedFrom, modules },
  });
  const tip = 'b'.repeat(40);
  const webTaps = [join(redTree, 'web', 'out', 'a.tap'), join(redTree, 'web', 'out', 'b.tap')];
  const webLcov = join(redTree, 'web', 'lcov.info');
  const apiXml = join(redTree, 'api', 'results.xml');
  const text = (value: string) => ({ kind: 'text' as const, text: value });
  const passingXml = '<testsuites><testcase name="serves"/></testsuites>';
  // What both modules wrote: web's failing test in one of its two reports.
  const wrote = {
    found: { 'web/out/*.tap': webTaps, 'web/lcov.info': [webLcov], 'api/results.xml': [apiXml] },
    files: {
      [webTaps[0] ?? '']: text(stubFails),
      [webTaps[1] ?? '']: text('ok 1 - other\n1..1'),
      [apiXml]: text(passingXml),
    } as Record<string, OutDocRead>,
  };

  it("clears every report path the map names before the run, and reads each module's report after it", async () => {
    const { order, run, execOptions } = setup({
      ...wrote,
      maps: { [gaugeStart]: mapOf(web, api), [tip]: mapOf(web, api) },
      // No testReport in foedrum.jsonc, and nothing on stdout: the map says where the reports are.
      report: null,
      test: { exitCode: 1, stdout: 'not TAP' },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.equal(execOptions[0]?.maxOutputBytes, undefined);
    assert.deepEqual(
      order.filter((line) => !line.startsWith('git')),
      [
        `find web/out/*.tap in ${redTree}`,
        `clear ${webTaps[0]}`,
        `clear ${webTaps[1]}`,
        `find web/lcov.info in ${redTree}`,
        `clear ${webLcov}`,
        `find api/results.xml in ${redTree}`,
        `clear ${apiXml}`,
        `exec npm test in ${redTree}`,
        `find web/out/*.tap in ${redTree}`,
        `read ${webTaps[0]} inside ${redTree}`,
        `read ${webTaps[1]} inside ${redTree}`,
        `find web/lcov.info in ${redTree}`,
        `find api/results.xml in ${redTree}`,
        `read ${apiXml} inside ${redTree}`,
      ],
    );
    // Nothing deleted, so the base's files are not listed.
    assert.deepEqual(
      order.filter((line) => line.startsWith('git ls-tree')),
      [],
    );
  });

  it('still refuses a red proof whose report places a skip in a line its step added: regression test', async () => {
    const skip = `<testsuites>
  <testcase name="serves"/>
  <testcase name="later" file="test/add.test.mjs" line="2"><skipped/></testcase>
</testsuites>`;
    const { run } = setup({
      ...wrote,
      files: { ...wrote.files, [apiXml]: text(skip) },
      maps: { [gaugeStart]: mapOf(web, api), [tip]: mapOf(web, api) },
      report: null,
      test: { exitCode: 1, stdout: '' },
    });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'failed',
      retryable: false,
      reason:
        'the red proof of step gauge failed: test "later" is skipped at test/add.test.mjs:2, a line the step added, so it proves nothing',
    });
  });

  it("judges no uncovered lines in a red proof that passes on a run that exited 0: the uncovered-line check is a check step's: regression test", async () => {
    // The exit code decides nothing: a red proof can pass on a run that exited 0.
    const { order, run } = setup({
      ...wrote,
      maps: { [gaugeStart]: mapOf(web, api), [tip]: mapOf(web, api) },
      report: null,
      test: { exitCode: 0, stdout: 'not TAP' },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.equal(end.coverage, undefined);
    // The red proof reads the proven step's commits; the uncovered-line check would read the
    // batch's change from its base to the step's tip, line by line.
    assert.ok(
      !order.some((line) => line.includes('--unified=0') && line.includes(tip)),
      order.join('|'),
    );
    // Its reports are cleared once, by the red proof, never again for a check step's reading.
    assert.deepEqual(
      order.filter((line) => line === `clear ${webLcov}`),
      [`clear ${webLcov}`],
    );
  });

  it("blocks a red proof on its environment when the batch's map names git's own files as a report", async () => {
    const odd: TestMapModule = {
      name: 'odd',
      code: ['odd/**'],
      tests: { paths: ['odd-test/**'] },
      testReport: { format: 'tap', path: 'odd.tap' },
      coverage: { format: 'lcov', path: '.git' },
    };
    const { order, run } = setup({
      ...wrote,
      maps: { [gaugeStart]: mapOf(web, api), [tip]: mapOf(web, api, odd) },
      report: null,
    });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: "the reports of the test map cannot be cleared: .git is git's own, never a report",
    });
    assert.ok(
      order.some((line) => line.startsWith('git')),
      order.join('|'),
    );
    assert.ok(!order.some((line) => line.startsWith('clear')), order.join('|'));
  });

  it("counts a module the base's map lists that wrote no report as a load error", async () => {
    const { run } = setup({ maps: { [gaugeStart]: mapOf(web), [tip]: mapOf(web) } });
    assert.deepEqual(
      (await run()).ending,
      failedWith(
        'the red proof of step gauge failed: the run has a load, compile, import or collection error: module "web" wrote no test report at web/out/*.tap',
      ),
    );
  });

  it("counts a module the base's map lists that wrote no coverage report as a load error, unless it has no coverage tool", async () => {
    const found = { 'web/out/*.tap': webTaps, 'api/results.xml': [apiXml] };
    const { run } = setup({
      ...wrote,
      found,
      maps: { [gaugeStart]: mapOf(web), [tip]: mapOf(web) },
    });
    assert.deepEqual(
      (await run()).ending,
      failedWith(
        'the red proof of step gauge failed: the run has a load, compile, import or collection error: module "web" wrote no coverage report at web/lcov.info',
      ),
    );
    const none = setup({
      ...wrote,
      found,
      maps: { [gaugeStart]: mapOf({ ...web, coverage: 'none' }), [tip]: mapOf(web) },
    });
    assert.deepEqual((await none.run()).ending, { kind: 'succeeded', output: null });
  });

  it('leaves a module only the batch lists that wrote no report to the unreached rule: regression test', async () => {
    const found = { 'web/out/*.tap': webTaps, 'web/lcov.info': [webLcov] };
    const { run } = setup({
      ...wrote,
      found,
      maps: { [gaugeStart]: mapOf(web), [tip]: mapOf(web, api) },
    });
    assert.deepEqual((await run()).ending, { kind: 'succeeded', output: null });
  });

  it("sticks a red proof on its environment when a module's test report pattern names a folder", async () => {
    const results = join(redTree, 'api', 'TestResults');
    const folderApi: TestMapModule = { ...api, testReport: { format: 'junit', path: 'api/*' } };
    const { run } = setup({
      ...wrote,
      found: { ...wrote.found, 'api/*': [results] },
      folders: [results],
      maps: { [gaugeStart]: mapOf(web, folderApi), [tip]: mapOf(web, folderApi) },
    });
    assert.deepEqual((await run()).ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'the test report pattern api/* of module "api" names a folder, api/TestResults: name the report file in the test map, such as api/TestResults/<file>.xml (ADR 0274)',
    });
  });

  it('reads the map the batch added when the base has none, and lists no deleted files', async () => {
    const { order, run } = setup({ ...wrote, maps: { [tip]: mapOf(web) } });
    assert.deepEqual((await run()).ending, { kind: 'succeeded', output: null });
    assert.ok(order.includes(`read ${webTaps[0]} inside ${redTree}`), order.join('\n'));
    assert.deepEqual(
      order.filter((line) => line.includes('--diff-filter=D')),
      [],
    );
  });

  it('drops a base module whose every file the batch deleted, and keeps one it left a file of', async () => {
    const old: TestMapModule = {
      ...api,
      name: 'old',
      code: ['old/src/**'],
      tests: { paths: ['old/test/**'] },
      testReport: { format: 'tap', path: 'old.tap' },
    };
    const maps = { [gaugeStart]: mapOf(web, old), [tip]: mapOf(web) };
    const gone = ['old/src/a.ts', 'old/test/a.test.ts'];
    const listed = (paths: string[]) => paths.map((path) => `${path}\u0000`).join('');
    const { order, run } = setup({
      ...wrote,
      maps,
      deleted: listed(gone),
      atBase: listed([...gone, 'src/x.ts']),
    });
    assert.deepEqual((await run()).ending, { kind: 'succeeded', output: null });
    assert.deepEqual(
      order.filter((line) => line.startsWith('git ') && !line.includes(' --unified=0 ')),
      [
        `git diff --name-only -z --no-renames --diff-filter=D ${gaugeStart} ${tip} in ${clone}`,
        `git ls-tree -r -z --name-only ${gaugeStart} in ${clone}`,
      ],
    );
    const kept = setup({
      ...wrote,
      maps,
      deleted: listed(gone),
      atBase: listed([...gone, 'old/src/b.ts']),
    });
    assert.deepEqual(
      (await kept.run()).ending,
      failedWith(
        'the red proof of step gauge failed: the run has a load, compile, import or collection error: module "old" wrote no test report at old.tap',
      ),
    );
  });

  it('sticks a red proof on its environment before the run when a module writes a TRX report', async () => {
    const billing: TestMapModule = {
      ...api,
      name: 'billing',
      testReport: { format: 'trx', path: 'svc/test/*/TestResults' },
    };
    const { order, run } = setup({
      maps: { [gaugeStart]: mapOf(web), [tip]: mapOf(web, billing) },
    });
    assert.deepEqual((await run()).ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'module "billing" of the test map writes a TRX test report, which Foedrum does not read yet: make its tests write JUnit XML to a file and name that file in the test map (ADR 0274)',
    });
    assert.ok(!order.some((line) => line.startsWith('exec')), order.join('\n'));
  });

  it('is blocked on the environment, running nothing, when a report path is refused or cannot be cleared', async () => {
    const maps = { [gaugeStart]: mapOf(web), [tip]: mapOf(web) };
    const refused = setup({
      ...wrote,
      maps,
      refusedPatterns: { 'web/lcov.info': 'web/lcov.info leads out of the worktree' },
    });
    assert.deepEqual((await refused.run()).ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'the reports of the test map cannot be cleared: web/lcov.info leads out of the worktree',
    });
    assert.ok(!refused.order.some((line) => line.startsWith('exec')), refused.order.join('\n'));
    const held = setup({ ...wrote, maps, clearFails: 'it is held open' });
    assert.deepEqual((await held.run()).ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'the reports of the test map cannot be cleared: web/out/*.tap cannot be cleared: it is held open',
    });
    assert.ok(!held.order.some((line) => line.startsWith('exec')), held.order.join('\n'));
  });

  // Review of #1257: the setup ran before the reports could not be cleared; its reading, and so its
  // time on the receipt (ADR 0436), stays on the blocked end.
  it('keeps the setup reading when a report cannot be cleared after the setup ran', async () => {
    const maps = { [gaugeStart]: mapOf(web), [tip]: mapOf(web) };
    const held = setup({ ...wrote, maps, clearFails: 'it is held open', prepare: 'npm ci' });
    const end = await held.run();
    assert.equal(end.ending.kind, 'blocked');
    assert.deepEqual(
      end.readings?.map((reading) => ('setup' in reading ? reading.command : undefined)),
      ['npm ci'],
    );
  });

  it("fails when a module's report cannot be read or is not in its format", async () => {
    const maps = { [gaugeStart]: mapOf(web), [tip]: mapOf(web) };
    const unread = setup({
      ...wrote,
      maps,
      files: { ...wrote.files, [webTaps[1] ?? '']: { kind: 'unread', reason: 'it is a link' } },
    });
    assert.deepEqual(
      (await unread.run()).ending,
      failedWith(
        'the red proof of step gauge failed: the test report web/out/b.tap of module "web" cannot be read: it is a link',
      ),
    );
    const garbled = setup({
      ...wrote,
      maps,
      files: { ...wrote.files, [webTaps[1] ?? '']: text('not TAP') },
    });
    assert.deepEqual(
      (await garbled.run()).ending,
      failedWith(
        'the red proof of step gauge failed: the test report web/out/b.tap of module "web" is not TAP: it has no TAP test point',
      ),
    );
  });

  it("sticks a red proof whose base's map cannot be read, and fails one whose own map cannot be", async () => {
    const bad = { kind: 'unreadable' as const, reason: 'it is not JSONC' };
    const base = setup({ ...wrote, maps: { [gaugeStart]: bad, [tip]: mapOf(web) } });
    assert.deepEqual((await base.run()).ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `the test map of acme/api at ${gaugeStart} cannot be read: it is not JSONC`,
    });
    const own = setup({ ...wrote, maps: { [gaugeStart]: mapOf(web), [tip]: bad } });
    assert.deepEqual((await own.run()).ending, {
      kind: 'failed',
      retryable: false,
      reason: `the test map of acme/api at ${tip} cannot be read: it is not JSONC`,
    });
    assert.ok(!own.order.some((line) => line.startsWith('exec')), own.order.join('\n'));
  });

  it('settles a mapped test check that did not exit as any check does, reading no report: regression test', async () => {
    const { order, run } = setup({
      ...wrote,
      maps: { [gaugeStart]: mapOf(web), [tip]: mapOf(web) },
      test: { exitCode: null, killed: 'timed-out', stdout: '' },
    });
    const end = await run();
    assert.equal(end.ending.kind, 'failed');
    assert.deepEqual(
      end.readings?.map((reading) => reading.result),
      ['killed'],
    );
    assert.ok(order.includes(`exec npm test in ${redTree}`), order.join('\n'));
    assert.ok(!order.some((line) => line.startsWith('read ')), order.join('\n'));
  });

  it('reads the map and the deleted files at the base the batch merged (ADR 0164): regression test', async () => {
    const merged = 'e'.repeat(40);
    const key = effectKey.encode(baseMergeKey({ batchId: '12-1', stepId: 'gauge', attempt: 1 }));
    const merge: Event = {
      type: 'effect.applied',
      key,
      result: { base: merged, merged: 'f'.repeat(40) },
    };
    // Only the merged base's map lists web: the start's map would leave it unread.
    const { order, run } = setup({
      ...wrote,
      events: [...ordered, ...gauged, merge, ...redStarted],
      maps: { [gaugeStart]: mapOf(api), [merged]: mapOf(web), [tip]: mapOf(web) },
    });
    assert.deepEqual((await run()).ending, { kind: 'succeeded', output: null });
    assert.ok(
      order.includes(
        `git diff --name-only -z --no-renames --diff-filter=D ${merged} ${tip} in ${clone}`,
      ),
      order.join('\n'),
    );
  });

  it('reads the map and the deleted files at where the batch started when its merge is not on the line to the tip (ADR 0452)', async () => {
    const merged = 'e'.repeat(40);
    const mergeCommit = 'f'.repeat(40);
    const key = effectKey.encode(baseMergeKey({ batchId: '12-1', stepId: 'gauge', attempt: 1 }));
    const merge: Event = {
      type: 'effect.applied',
      key,
      result: { base: merged, merged: mergeCommit },
    };
    // Only the start's map lists web: the map of the merged base would leave it unread.
    const { order, run } = setup({
      ...wrote,
      events: [...ordered, ...gauged, merge, ...redStarted],
      maps: { [gaugeStart]: mapOf(web), [merged]: mapOf(api), [tip]: mapOf(web) },
      offLine: [mergeCommit],
    });
    assert.deepEqual((await run()).ending, { kind: 'succeeded', output: null });
    assert.ok(
      order.includes(
        `git diff --name-only -z --no-renames --diff-filter=D ${gaugeStart} ${tip} in ${clone}`,
      ),
      order.join('\n'),
    );
  });

  describe('the merge of the base on the line to the red step branch, asked of git (#1225, ADR 0452)', () => {
    const merged = 'e'.repeat(40);
    const mergeCommit = 'f'.repeat(40);
    const merge: Event = {
      type: 'effect.applied',
      key: effectKey.encode(baseMergeKey({ batchId: '12-1', stepId: 'gauge', attempt: 1 })),
      result: { base: merged, merged: mergeCommit },
    };
    // The manifests are stale, so the freshness read and the red proof's maps both read the merged
    // base: the readers a red proof has.
    const proof = () =>
      setup({
        ...wrote,
        events: [...ordered, ...gauged, merge, ...redStarted],
        maps: { [gaugeStart]: mapOf(api), [merged]: mapOf(web), [tip]: mapOf(web) },
        manifests: { kind: 'stale', added: ['api/package.json'], removed: [] },
        touched: [],
      });
    const asked = (order: readonly string[]) =>
      order.filter((line) => line.startsWith('git merge-base'));

    it('asks git once for one red proof with one recorded merge, whoever reads the merged base', async () => {
      const { order, run } = proof();
      assert.deepEqual((await run()).ending, { kind: 'succeeded', output: null });
      assert.equal(asked(order).length, 1, order.join('\n'));
    });

    it("asks of the step's branch and not of the commit it started at: regression test", async () => {
      const { order, run } = proof();
      await run();
      assert.deepEqual(
        [...new Set(asked(order))],
        [`git merge-base --is-ancestor ${mergeCommit} refs/heads/foedrum/12-1/red/1 in ${clone}`],
      );
    });
  });

  it('is blocked on the environment when git cannot list the deleted files or the files at the base: regression test', async () => {
    const maps = { [gaugeStart]: mapOf(web), [tip]: mapOf(web) };
    const failed = (stderr: string): GitResult => ({ code: 128, stdout: '', stderr });
    const cases: [Partial<Parameters<typeof setup>[0]>, string][] = [
      [
        { deleted: failed('warning: x\nfatal: bad object\n') },
        `the files deleted since ${gaugeStart} cannot be read: fatal: bad object`,
      ],
      [
        { deleted: 'old/a.ts\u0000', atBase: failed('fatal: not a tree\n') },
        `the files at ${gaugeStart} cannot be read: fatal: not a tree`,
      ],
      [
        { deleted: failed('') },
        `the files deleted since ${gaugeStart} cannot be read: git exited with 128`,
      ],
    ];
    for (const [more, summary] of cases) {
      const { order, run } = setup({ ...wrote, maps, ...more });
      assert.deepEqual((await run()).ending, {
        kind: 'blocked',
        blockerKind: 'environment',
        summary,
      });
      assert.ok(!order.some((line) => line.startsWith('exec')), order.join('\n'));
    }
  });

  it("names git's last line without its leading spaces when it cannot list the deleted files", async () => {
    const maps = { [gaugeStart]: mapOf(web), [tip]: mapOf(web) };
    const deleted: GitResult = { code: 128, stdout: '', stderr: 'error: x\n   fatal: y\n' };
    const { run } = setup({ ...wrote, maps, deleted });
    assert.deepEqual((await run()).ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `the files deleted since ${gaugeStart} cannot be read: fatal: y`,
    });
  });

  it("places a test the run writes under the worktree's real path, which the runner asks the file system for", async () => {
    const real = join('/private', redTree);
    const located = [
      'TAP version 13',
      'not ok 1 - adds two numbers',
      '  ---',
      `  location: '${join(real, 'test', 'add.test.mjs').replaceAll('\\', '\\\\')}:1:1'`,
      '  ...',
      '1..1',
    ].join('\n');
    const maps = { [gaugeStart]: mapOf(web), [tip]: mapOf(web) };
    const files = { ...wrote.files, [webTaps[0] ?? '']: text(located) };
    const linked = setup({
      ...wrote,
      files,
      maps,
      realPathOf: (path) => (path === redTree ? real : path),
    });
    assert.deepEqual((await linked.run()).ending, { kind: 'succeeded', output: null });
    // Without the link the place is outside the worktree.
    const unlinked = setup({ ...wrote, files, maps });
    const ending = (await unlinked.run()).ending;
    assert.match(
      ending.kind === 'failed' ? ending.reason : '',
      /no failing test lies in a test file the step changed/,
    );
  });

  it("folds a report path's case against git's on the platforms whose file system folds it: regression test", async () => {
    const located = [
      'TAP version 13',
      'not ok 1 - adds two numbers',
      '  ---',
      `  location: '${join(redTree, 'Test', 'Add.test.mjs').replaceAll('\\', '\\\\')}:1:1'`,
      '  ...',
      '1..1',
    ].join('\n');
    const maps = { [gaugeStart]: mapOf(web), [tip]: mapOf(web) };
    const files = { ...wrote.files, [webTaps[0] ?? '']: text(located) };
    const folded = setup({ ...wrote, files, maps, platform: 'darwin' });
    assert.deepEqual((await folded.run()).ending, { kind: 'succeeded', output: null });
    const ending = (await setup({ ...wrote, files, maps }).run()).ending;
    assert.match(
      ending.kind === 'failed' ? ending.reason : '',
      /no failing test lies in a test file the step changed/,
    );
  });

  it("places the step's changed files in the map's areas: a step outside them is refused", async () => {
    const elsewhere: TestMapModule = { ...web, tests: { paths: ['spec/**'] } };
    const { run } = setup({
      ...wrote,
      maps: { [gaugeStart]: mapOf(elsewhere), [tip]: mapOf(elsewhere) },
    });
    assert.deepEqual(
      (await run()).ending,
      failedWith(
        'the red proof of step gauge failed: the step changed no file in a test area of the test map, nor in a module whose tests are inline',
      ),
    );
  });
});

describe('createCheckRunner: the red reading names its failing tests (#779)', () => {
  /** A TAP report of `count` failing tests, then one that passes. */
  const failingTap = (count: number): string =>
    [
      'TAP version 13',
      ...Array.from({ length: count }, (_, n) => `not ok ${n + 1} - fails ${n + 1}`),
      `ok ${count + 1} - passes`,
      `1..${count + 1}`,
    ].join('\n');

  it('a red reading of a test command that writes its report to a file names its failing tests', async () => {
    const end = await setup(onMap(failingTap(12))).run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(end.readings, [
      {
        result: 'exited',
        check: 'test',
        command: 'npm test',
        durationMs: 0,
        exitCode: 1,
        tail: '',
        failing: {
          tests: Array.from({ length: 10 }, (_, n) => `fails ${n + 1}`),
          more: 2,
        },
      },
    ]);
  });

  it('a red reading leaves out a failing test name that looks like a secret and cuts a long one', async () => {
    const token = `ghp_${'a1B2c3D4e5'.repeat(4)}`.slice(0, 40);
    const long = `adds ${'x'.repeat(300)}`;
    const tap = ['TAP version 13', `not ok 1 - leaks ${token}`, `not ok 2 - ${long}`, '1..2'];
    const end = await setup(onMap(tap.join('\n'))).run();
    const [reading] = end.readings ?? [];
    const failing = reading?.result === 'exited' ? reading.failing : undefined;
    assert.deepEqual(failing, {
      tests: ['[left out: a name that looks like a secret]', `${long.slice(0, 199)}…`],
      more: 0,
    });
  });

  it('a red proof that is not proven still names the failing tests of its reading: regression test', async () => {
    // The step's test lies outside the map's test areas, so the proof is refused.
    const elsewhere: MapRead = {
      kind: 'map',
      map: {
        derivedFrom: { globs: ['**/package.json'], paths: ['package.json'] },
        modules: [
          {
            name: 'api',
            code: ['src/**'],
            tests: { paths: ['spec/**'] },
            testReport: { format: 'tap', path: 'test.tap' },
            coverage: 'none',
          },
        ],
      },
    };
    const end = await setup({
      ...onMap(),
      maps: { [gaugeStart]: elsewhere, ['b'.repeat(40)]: elsewhere },
    }).run();
    assert.equal(end.ending.kind, 'failed');
    const [reading] = end.readings ?? [];
    assert.deepEqual(reading?.result === 'exited' && reading.failing, {
      tests: ['adds two numbers'],
      more: 0,
    });
  });

  it('a red reading that exited 0 names no failing test, though its report has one: regression test', async () => {
    const end = await setup({ ...onMap(), test: { exitCode: 0, stdout: '' } }).run();
    assert.deepEqual(end.readings, [
      {
        result: 'exited',
        check: 'test',
        command: 'npm test',
        durationMs: 0,
        exitCode: 0,
        tail: '',
      },
    ]);
  });
});

describe('createCheckRunner: the red proof runs the test files the step changed (ADR 0512)', () => {
  const derivedFrom = { globs: ['**/package.json'], paths: ['package.json'] };
  const web: TestMapModule = {
    name: 'web',
    code: ['src/**'],
    tests: { paths: ['test/**'] },
    testReport: { format: 'tap', path: 'web/out/*.tap' },
    coverage: { format: 'lcov', path: 'web/lcov.info' },
  };
  const api: TestMapModule = {
    name: 'api',
    code: ['api/src/**'],
    tests: { paths: ['api/test/**'] },
    testReport: { format: 'junit', path: 'api/results.xml' },
    coverage: 'none',
  };
  const tip = 'b'.repeat(40);
  const twoModules = (): Record<string, MapRead> => {
    const map: MapRead = { kind: 'map', map: { derivedFrom, modules: [web, api] } };
    return { [gaugeStart]: map, [tip]: map };
  };
  const webTap = join(redTree, 'web', 'out', 'a.tap');
  const apiXml = join(redTree, 'api', 'results.xml');
  const passingXml = '<testsuites><testcase name="serves"/></testsuites>';
  const named: RepositoryChecks = { ...repository, testFiles: 'npm test -- {files}' };
  const webTest = 'test/a.test.mjs';
  const apiTest = 'api/test/b.test.mjs';
  const adding = (file: string): string =>
    [
      `diff --git a/${file} b/${file}`,
      '--- /dev/null',
      `+++ b/${file}`,
      '@@ -0,0 +1,3 @@',
      "+test('serves', () => {",
      '+  assert.equal(serve(), 1);',
      '+});',
      '',
    ].join('\n');
  const changing = (...files: string[]): GitResult => ({
    code: 0,
    stdout: files.map(adding).join(''),
    stderr: '',
  });
  /** What both modules wrote: web's failing test, and api's passing one. */
  const wrote = {
    found: { 'web/out/*.tap': [webTap], 'api/results.xml': [apiXml] },
    files: {
      [webTap]: { kind: 'text', text: stubFails },
      [apiXml]: { kind: 'text', text: passingXml },
    } as Record<string, OutDocRead>,
  };
  const execs = (order: string[]): string[] => order.filter((line) => line.startsWith('exec '));
  /** The test files an `exec npm test -- <files>` line names, sorted. */
  const filesOf = (line: string | undefined): string[] =>
    (/^exec npm test -- (.*) in /.exec(line ?? '')?.[1] ?? '').split(' ').sort();

  it("runs only the test file the step changed, through the repository's testFiles, and proves red on its failing test", async () => {
    const { order, run } = setup({ ...onMap(), checks: named });
    const end = await run();
    assert.deepEqual(execs(order), [`exec npm test -- test/add.test.mjs in ${redTree}`]);
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(
      end.readings?.map((reading) => 'command' in reading && reading.command),
      ['npm test -- test/add.test.mjs'],
    );
  });

  it('runs the whole test check when the repository names no testFiles: regression test', async () => {
    const { order, run } = setup(onMap());
    const end = await run();
    assert.deepEqual(execs(order), [`exec npm test in ${redTree}`]);
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('refuses a red proof whose files-only run has a load error in a changed test file', async () => {
    const { order, run } = setup({ ...onMap(compileError), checks: named });
    const end = await run();
    assert.deepEqual(execs(order), [`exec npm test -- test/add.test.mjs in ${redTree}`]);
    assert.deepEqual(
      end.ending,
      failedWith(
        "the red proof of step gauge failed: the run has a load, compile, import or collection error: SyntaxError: The requested module '../src/add.mjs' does not provide an export named 'add'",
      ),
    );
  });

  it("keeps the files-only run's reading, with its own command, when a load error in a changed test file refuses the proof", async () => {
    const { run } = setup({ ...onMap(compileError), checks: named });
    const end = await run();
    assert.equal(end.ending.kind, 'failed');
    assert.deepEqual(
      end.readings?.map((reading) => 'command' in reading && reading.command),
      ['npm test -- test/add.test.mjs'],
    );
  });

  it("keeps the files-only run's reading, with its own command, when a module whose files it named wrote no report", async () => {
    const { run } = setup({
      ...wrote,
      found: { 'web/out/*.tap': [webTap] },
      checks: named,
      diff: changing(webTest, apiTest),
      maps: twoModules(),
      report: null,
      test: { exitCode: 1, stdout: '' },
    });
    const end = await run();
    assert.equal(end.ending.kind, 'failed');
    assert.equal(end.readings?.length, 1);
    const [reading] = end.readings ?? [];
    const command = reading !== undefined && 'command' in reading ? reading.command : '';
    assert.ok(command.startsWith('npm test -- '), command);
    assert.deepEqual(command.slice('npm test -- '.length).split(' ').sort(), [apiTest, webTest]);
  });

  it("runs the Gauger's tests of two modules in one files-only run, and reads both modules' reports", async () => {
    const { order, run } = setup({
      ...wrote,
      checks: named,
      diff: changing(webTest, apiTest),
      maps: twoModules(),
      report: null,
      test: { exitCode: 1, stdout: '' },
    });
    const end = await run();
    assert.equal(execs(order).length, 1, order.join('\n'));
    assert.deepEqual(filesOf(execs(order)[0]), [apiTest, webTest]);
    assert.ok(order.includes(`read ${webTap} inside ${redTree}`), order.join('\n'));
    assert.ok(order.includes(`read ${apiXml} inside ${redTree}`), order.join('\n'));
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('asks no report of a module whose test files the run did not name, and no coverage of a files-only run', async () => {
    // api wrote nothing, and web's coverage tool wrote no lcov: neither is a load error.
    const { order, run } = setup({
      ...wrote,
      found: { 'web/out/*.tap': [webTap] },
      checks: named,
      diff: changing(webTest),
      maps: twoModules(),
      report: null,
      test: { exitCode: 1, stdout: '' },
    });
    const end = await run();
    assert.deepEqual(execs(order), [`exec npm test -- ${webTest} in ${redTree}`]);
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('refuses a red proof whose files-only run leaves out a module whose test files it named', async () => {
    const { order, run } = setup({
      ...wrote,
      found: { 'web/out/*.tap': [webTap] },
      checks: named,
      diff: changing(webTest, apiTest),
      maps: twoModules(),
      report: null,
      test: { exitCode: 1, stdout: '' },
    });
    const end = await run();
    assert.equal(execs(order).length, 1, order.join('\n'));
    assert.deepEqual(filesOf(execs(order)[0]), [apiTest, webTest]);
    assert.equal(end.ending.kind, 'failed');
    assert.match(
      end.ending.kind === 'failed' ? end.ending.reason : '',
      /load, compile, import or collection error: .*module "api" wrote no test report at api\/results\.xml/,
    );
  });

  it('leaves a changed helper of a test area, whose name marks no test, out of the files-only run', async () => {
    const { order, run } = setup({
      ...wrote,
      found: { 'web/out/*.tap': [webTap] },
      checks: named,
      diff: changing(webTest, 'test/helpers/build.mjs'),
      maps: twoModules(),
      report: null,
      test: { exitCode: 1, stdout: '' },
    });
    const end = await run();
    assert.deepEqual(execs(order), [`exec npm test -- ${webTest} in ${redTree}`]);
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('leaves a file whose name ends in Test.cs.snap out of the files-only run, as the Test suffix must end the name', async () => {
    const { order, run } = setup({
      ...wrote,
      found: { 'web/out/*.tap': [webTap] },
      checks: named,
      diff: changing(webTest, 'test/fixtures/ServiceTest.cs.snap'),
      maps: twoModules(),
      report: null,
      test: { exitCode: 1, stdout: '' },
    });
    const end = await run();
    assert.deepEqual(execs(order), [`exec npm test -- ${webTest} in ${redTree}`]);
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  describe('a repository whose tests are marked by their folder only (ADR 1345)', () => {
    const jest: TestMapModule = {
      name: 'js',
      code: ['src/**'],
      tests: { paths: ['__tests__/**'] },
      testReport: { format: 'tap', path: 'out/*.tap' },
      coverage: 'none',
    };
    const jestMap: MapRead = { kind: 'map', map: { derivedFrom, modules: [jest] } };
    const jestTap = join(redTree, 'out', 'a.tap');
    const onJest = (...files: string[]) => ({
      found: { 'out/*.tap': [jestTap] },
      files: { [jestTap]: { kind: 'text', text: stubFails } } as Record<string, OutDocRead>,
      checks: named,
      diff: changing(...files),
      maps: { [gaugeStart]: jestMap, [tip]: jestMap },
      report: null,
      test: { exitCode: 1, stdout: '' },
    });

    it('runs a changed test file whose name marks no test, and proves red on its failing test', async () => {
      const { order, run } = setup(onJest('__tests__/add.js'));
      const end = await run();
      assert.deepEqual(execs(order), [`exec npm test -- __tests__/add.js in ${redTree}`]);
      assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    });

    it('leaves a changed helper of the same test area out of the run, beside the test file: regression test', async () => {
      const { order, run } = setup(
        onJest('__tests__/add.test.js', '__tests__/helpers/build.js', '__tests__/__mocks__/fs.js'),
      );
      const end = await run();
      assert.deepEqual(execs(order), [`exec npm test -- __tests__/add.test.js in ${redTree}`]);
      assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    });
  });

  describe('a Python module whose test command is pytest (ADR 1487)', () => {
    const python: TestMapModule = {
      name: 'py',
      code: ['src/**'],
      tests: { paths: ['tests/**'] },
      testReport: { format: 'tap', path: 'out/*.tap' },
      coverage: 'none',
    };
    const pythonMap: MapRead = { kind: 'map', map: { derivedFrom, modules: [python] } };
    const pythonTap = join(redTree, 'out', 'a.tap');
    const onPython = (...files: string[]) => ({
      found: { 'out/*.tap': [pythonTap] },
      files: { [pythonTap]: { kind: 'text', text: stubFails } } as Record<string, OutDocRead>,
      checks: { ...repository, testFiles: 'python -m pytest {files}' },
      diff: changing(...files),
      maps: { [gaugeStart]: pythonMap, [tip]: pythonMap },
      report: null,
      test: { exitCode: 1, stdout: '' },
    });

    it('leaves a changed tests/run.sh out of the run, beside tests/add.py', async () => {
      const { order, run } = setup(onPython('tests/run.sh', 'tests/add.py'));
      const end = await run();
      assert.deepEqual(execs(order), [`exec python -m pytest tests/add.py in ${redTree}`]);
      assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    });

    it('leaves a changed C fixture out of the run, beside tests/add.py', async () => {
      const { order, run } = setup(onPython('tests/x.h', 'tests/add.py'));
      const end = await run();
      assert.deepEqual(execs(order), [`exec python -m pytest tests/add.py in ${redTree}`]);
      assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    });

    it('runs a changed tests/add.py alone: regression test', async () => {
      const { order, run } = setup(onPython('tests/add.py'));
      const end = await run();
      assert.deepEqual(execs(order), [`exec python -m pytest tests/add.py in ${redTree}`]);
      assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    });
  });

  it('refuses a changed test file a command line cannot carry as one word, running no test', async () => {
    const { order, run } = setup({
      ...onMap(),
      checks: named,
      diff: changing('test/a;b.test.mjs'),
    });
    const end = await run();
    assert.deepEqual(execs(order), []);
    assert.equal(end.ending.kind, 'failed');
    assert.match(
      end.ending.kind === 'failed' ? end.ending.reason : '',
      /cannot be listed on one line/,
    );
  });
});
