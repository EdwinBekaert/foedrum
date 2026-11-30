// The test kinds of a check step (#1175): a module of the test map lists kinds of tests its `test`
// check does not run, and `foedrum.jsonc` holds one command per kind. A check step runs the command
// of a kind whose test files the batch added or changed, with those files only, right after `test`,
// and reads that kind's coverage beside the module's, so a changed line either run tested is tested
// (ADR 0274). Through an injected git, maps, report paths and process runner (ADR 0021).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { RepositoryChecks } from '../../src/checks/gravity.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import type { ReadCoverage } from '../../src/formats/coverage-report.ts';
import { parseLcov } from '../../src/formats/lcov.ts';
import type { BoundedRead } from '../../src/platform/bounded-read.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Command } from '../../src/schemas/primitives.ts';
import type { TestMap, TestMapModule } from '../../src/schemas/test-map.ts';
import type { Git } from '../../src/workspace/git.ts';

const worktree = join('/work', 'acme.api', 'attempts', '12-1', 'green', '1');
const clone = join('/work', 'acme.api', 'clone.git');
const ref = { batchId: '12-1', stepId: 'green', attempt: 1 };
const now = new Date('2026-11-30T12:00:00.000Z');
const deadlineAt = '2026-11-30T12:30:00.000Z';
const base = 'a'.repeat(40);
const tip = 'c'.repeat(40);
const head = 'refs/heads/foedrum/12-1/green/1';

const events: Event[] = [
  { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt },
  { type: 'batch.recipe_chosen', batchId: '12-1', recipe: 'pale', reason: 'l', source: 'label' },
  { type: 'step.scheduled', batchId: '12-1', stepId: 'implement', attempt: 1, deadlineAt },
  {
    type: 'step.started',
    at: '2026-11-30T11:00:00.000Z',
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    worktree: { repo: 'acme/api', path: join(worktree, 'i'), branch: 'b/i', commit: base },
  },
  {
    type: 'step.finished',
    at: '2026-11-30T11:00:00.000Z',
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    outcome: { kind: 'succeeded', output: null },
  },
  { type: 'step.scheduled', ...ref, deadlineAt },
  {
    type: 'step.started',
    at: '2026-11-30T11:00:00.000Z',
    ...ref,
    worktree: { repo: 'acme/api', path: worktree, branch: 'foedrum/12-1/green/1', commit: tip },
  },
];

/** A kind of tests the module's `test` check does not run, as the map lists it. */
interface Kind {
  kind: string;
  paths: string[];
  coverage: { format: 'lcov'; path: string };
}

const integration: Kind = {
  kind: 'integration',
  paths: ['test/integration/**/*.test.ts'],
  coverage: { format: 'lcov', path: '.foedrum/tmp/integration.lcov' },
};
const kindReport = integration.coverage.path;
const kindCommand = 'npm run test:integration -- {files}';
const kindLine = (...files: string[]): string => `npm run test:integration -- ${files.join(' ')}`;

// The `test` check runs the unit tests only; the integration tests are the kind's.
const calc: TestMapModule & { kinds: Kind[] } = {
  name: 'calc',
  code: ['src/**'],
  tests: { paths: ['test/unit/**'] },
  testReport: { format: 'tap', path: 'tap.txt' },
  coverage: { format: 'lcov', path: 'lcov.info' },
  kinds: [integration],
};

const mapOf = (...modules: TestMapModule[]): MapRead => ({
  kind: 'map',
  map: { derivedFrom: { globs: ['**/package.json'], paths: [] }, modules } satisfies TestMap,
});

const lcov = (text: string): ReadCoverage => parseLcov(text, worktree);

/** An LCOV record of `file` with the hits of each line. */
const record = (file: string, hits: Record<number, number>): string =>
  [
    `SF:${file}`,
    ...Object.entries(hits).map(([line, hit]) => `DA:${line},${hit}`),
    'end_of_record',
  ].join('\n');

/** A diff of `file` that adds `lines` lines from line `at`. */
const adding = (file: string, at: number, lines: number): string =>
  [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -${at - 1},0 +${at},${lines} @@`,
    ...Array.from({ length: lines }, (_, index) => `+line ${at + index}`),
    '',
  ].join('\n');

/** A diff of `file` that deletes its `lines` lines. */
const deleting = (file: string, lines: number): string =>
  [
    `diff --git a/${file} b/${file}`,
    'deleted file mode 100644',
    `--- a/${file}`,
    '+++ /dev/null',
    `@@ -1,${lines} +0,0 @@`,
    ...Array.from({ length: lines }, (_, index) => `-line ${index + 1}`),
    '',
  ].join('\n');

const passingTap = { kind: 'text', text: 'TAP version 13\nok 1 - a\n1..1\n' } as const;

const setup = ({
  maps = { [base]: mapOf(calc), [tip]: mapOf(calc) } as Record<string, MapRead>,
  diff = '',
  /** The coverage each report path reads, by path. */
  coverage = {} as Record<string, ReadCoverage>,
  testExit = 0,
  /** The kind command's exit code. */
  kindExit = 0,
  /** The commands of foedrum.jsonc's `checks.kinds`. */
  kinds = { integration: kindCommand } as Record<string, Command> | undefined,
  stepRefs = ['test'] as readonly ('test' | 'lint')[],
  testChanged = undefined as string | undefined,
} = {}) => {
  const asked: string[] = [];
  const exec: ExecProcess = (line) => {
    asked.push(`run ${line}`);
    const exitCode = line.startsWith('npm run test:integration') ? kindExit : testExit;
    return Promise.resolve({ exitCode, stdout: '', stderr: '', output: '' });
  };
  const git: Git = async (cwd, args) => {
    assert.equal(cwd, clone);
    if (args.includes('diff')) return { code: 0, stdout: diff, stderr: '' };
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
      return { code: args[3] === head ? 0 : 1, stdout: '', stderr: '' };
    }
    if (args[0] === 'ls-tree') return { code: 0, stdout: '', stderr: '' };
    return { code: 1, stdout: '', stderr: `unexpected git ${args.join(' ')}` };
  };
  const stepChecks: StepChecks = {
    find: (recipe, stepId) => (recipe === 'pale' && stepId === 'green' ? stepRefs : undefined),
    any: () => true,
    proves: () => undefined,
    redProof: () => undefined,
  };
  const repository: RepositoryChecks = {
    build: null,
    typecheck: null,
    lint: 'npm run lint',
    format: null,
    test: 'npm test',
    ...(testChanged === undefined ? {} : { testChanged }),
    ...(kinds === undefined ? {} : { kinds }),
  };
  const testReports: Record<string, BoundedRead> = { [join(worktree, 'tap.txt')]: passingTap };
  const runner = createCheckRunner({
    state: () => fold(events),
    checks: stepChecks,
    repositoryChecks: () => repository,
    testReport: () => undefined,
    exec,
    git,
    clone: () => clone,
    reports: {
      clear: (file) => {
        asked.push(`clear ${file}`);
      },
      read: (file) => testReports[file] ?? { kind: 'missing' },
    },
    env: { base: {}, forced: {} },
    clock: () => now,
    platform: 'linux',
    testMap: {
      at: async (_repo, commit) =>
        maps[commit.startsWith('refs/heads/') ? tip : commit] ?? { kind: 'none' },
      reports: (pattern) => ({ paths: [join(worktree, ...pattern.split('/'))] }),
      coverage: (_format, path) => {
        asked.push(`coverage ${path}`);
        return coverage[path] ?? { readable: false, reason: `no report at ${path}` };
      },
      isFolder: () => false,
      manifests: async () => ({ kind: 'fresh' }),
    },
  });
  const run = () =>
    runner.start({ ref, limits: { outDoc: { file: 'out.md', schema: undefined as never } } }).ended;
  /** The commands the runner ran, in order. */
  const runs = (): string[] =>
    asked.filter((line) => line.startsWith('run ')).map((line) => line.slice('run '.length));
  return { run, asked, runs, runner };
};

/** The reason of a failed ending, or a failure of the test. */
const reasonOf = (end: { ending: { kind: string; reason?: string } }): string =>
  end.ending.kind === 'failed' && end.ending.reason !== undefined
    ? end.ending.reason
    : assert.fail(JSON.stringify(end.ending));

/** The summary of a blocked ending, or a failure of the test. */
const summaryOf = (end: { ending: { kind: string; summary?: string } }): string =>
  end.ending.kind === 'blocked' && end.ending.summary !== undefined
    ? end.ending.summary
    : assert.fail(JSON.stringify(end.ending));

const harness = 'test/integration/harness.test.ts';
const changedHarness = adding('src/harness.ts', 5, 2) + adding(harness, 1, 3);

describe('createCheckRunner: a kind of tests the batch changed (#1175)', () => {
  it("runs the kind's command with the changed test files of the kind, right after the test check", async () => {
    const { run, runs } = setup({
      diff: changedHarness,
      coverage: {
        'lcov.info': lcov(record('src/harness.ts', { 5: 1, 6: 1 })),
        [kindReport]: lcov(record('src/harness.ts', { 5: 1, 6: 1 })),
      },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(runs(), ['npm test', kindLine(harness)]);
  });

  it('runs it before the next check of the step, after the test check', async () => {
    const { run, runs } = setup({
      diff: changedHarness,
      stepRefs: ['test', 'lint'],
      coverage: {
        'lcov.info': lcov(record('src/harness.ts', { 5: 1, 6: 1 })),
        [kindReport]: lcov(record('src/harness.ts', { 5: 1, 6: 1 })),
      },
    });
    await run();
    assert.deepEqual(runs(), ['npm test', kindLine(harness), 'npm run lint']);
  });

  it("runs it after the repository's testChanged when it names one (ADR 0242)", async () => {
    const { run, runs } = setup({
      diff: changedHarness,
      testChanged: 'npm test -- --changed {base}',
      coverage: {
        'lcov.info': lcov(record('src/harness.ts', { 5: 1, 6: 1 })),
        [kindReport]: lcov(record('src/harness.ts', { 5: 1, 6: 1 })),
      },
    });
    await run();
    const [first, second, ...rest] = runs();
    assert.match(first ?? '', /^npm test -- --changed [0-9a-f]{40}$/);
    assert.equal(second, kindLine(harness));
    assert.deepEqual(rest, []);
  });

  it('runs it with the changed files its globs match, never another file the change holds', async () => {
    const second = 'test/integration/tasting/compare.test.ts';
    const { run, runs } = setup({
      diff:
        adding(harness, 1, 3) +
        // Under the kind's folder, but no test file of its globs: a helper the tests load.
        adding('test/integration/helper.ts', 1, 2) +
        adding('test/unit/calc.test.ts', 1, 2) +
        adding('src/harness.ts', 5, 1) +
        adding(second, 1, 4),
      coverage: {
        'lcov.info': lcov(record('src/harness.ts', { 5: 1 })),
        [kindReport]: lcov(record('src/harness.ts', { 5: 1 })),
      },
    });
    await run();
    assert.deepEqual(runs(), ['npm test', kindLine(harness, second)]);
  });

  it('counts a changed line only the kind ran as tested: the #1156 change no unit test reaches', async () => {
    const { run, asked } = setup({
      diff: changedHarness,
      coverage: {
        // The module's own run never ran the lines the integration test reaches.
        'lcov.info': lcov(record('src/harness.ts', { 5: 0, 6: 0 })),
        [kindReport]: lcov(record('src/harness.ts', { 5: 2, 6: 2 })),
      },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.ok(asked.includes(`coverage ${kindReport}`), asked.join('\n'));
  });

  it('counts a changed line only the test check ran as tested, though the kind did not', async () => {
    const { run, runs } = setup({
      diff: changedHarness,
      coverage: {
        'lcov.info': lcov(record('src/harness.ts', { 5: 1, 6: 1 })),
        [kindReport]: lcov(record('src/harness.ts', { 5: 0, 6: 0 })),
      },
    });
    const end = await run();
    assert.equal(runs().length, 2);
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('counts a changed line one run ran in each half as tested, the two reports merged', async () => {
    const { run, runs } = setup({
      diff: changedHarness,
      coverage: {
        'lcov.info': lcov(record('src/harness.ts', { 5: 1, 6: 0 })),
        [kindReport]: lcov(record('src/harness.ts', { 5: 0, 6: 1 })),
      },
    });
    const end = await run();
    assert.equal(runs().length, 2);
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('fails a changed line neither the test check nor the kind ran', async () => {
    const { run, runs } = setup({
      diff: changedHarness,
      coverage: {
        'lcov.info': lcov(record('src/harness.ts', { 5: 1, 6: 0 })),
        [kindReport]: lcov(record('src/harness.ts', { 5: 0, 6: 0 })),
      },
    });
    const end = await run();
    assert.equal(runs().length, 2, runs().join('|'));
    assert.equal(reasonOf(end), '1 changed line no test runs, all in src/harness.ts: line 6');
  });

  it("fails the step along its onFail route when the kind's run fails, naming the command", async () => {
    const { run } = setup({ diff: changedHarness, kindExit: 1 });
    const end = await run();
    assert.equal(end.ending.kind === 'failed' && end.ending.retryable, false);
    assert.ok(reasonOf(end).includes(kindLine(harness)), reasonOf(end));
  });

  it("clears the kind's coverage report before the kind's run", async () => {
    const { run, asked } = setup({
      diff: changedHarness,
      coverage: {
        'lcov.info': lcov(record('src/harness.ts', { 5: 1, 6: 1 })),
        [kindReport]: lcov(record('src/harness.ts', { 5: 1, 6: 1 })),
      },
    });
    await run();
    const cleared = asked.indexOf(`clear ${join(worktree, ...kindReport.split('/'))}`);
    const ran = asked.indexOf(`run ${kindLine(harness)}`);
    assert.ok(cleared >= 0, asked.join('\n'));
    assert.ok(ran >= 0 && cleared < ran, asked.join('\n'));
  });

  it("fails the step when the kind's run wrote no coverage report it can read, naming its path", async () => {
    const { run } = setup({
      diff: changedHarness,
      coverage: { 'lcov.info': lcov(record('src/harness.ts', { 5: 1, 6: 1 })) },
    });
    const end = await run();
    assert.ok(reasonOf(end).includes(kindReport), reasonOf(end));
  });

  it("refuses a changed test file of the kind that a command line cannot carry as one word, running nothing of the kind's", async () => {
    const odd = 'test/integration/a;b.test.ts';
    const { run, runs } = setup({ diff: adding(odd, 1, 2) });
    const end = await run();
    assert.match(reasonOf(end), /cannot be listed on one line/);
    assert.deepEqual(
      runs().filter((line) => line.includes('test:integration')),
      [],
    );
  });
});

describe('createCheckRunner: the kinds of the map and the commands of foedrum.jsonc (#1175)', () => {
  const covered = {
    'lcov.info': lcov(record('src/harness.ts', { 5: 1 })),
    [kindReport]: lcov(record('src/harness.ts', { 5: 1 })),
  };

  it('blocks the step on its environment, running nothing, for a kind the map names that foedrum.jsonc gives no command', async () => {
    const { run, runs } = setup({
      diff: adding('src/harness.ts', 5, 1),
      kinds: {},
      coverage: covered,
    });
    const end = await run();
    assert.equal(end.ending.kind === 'blocked' && end.ending.blockerKind, 'environment');
    assert.match(summaryOf(end), /integration/);
    assert.deepEqual(runs(), []);
  });

  it('blocks the step the same when foedrum.jsonc lists no kinds at all', async () => {
    const { run, runs } = setup({
      diff: adding('src/harness.ts', 5, 1),
      kinds: undefined,
      coverage: covered,
    });
    const end = await run();
    assert.match(summaryOf(end), /integration/);
    assert.deepEqual(runs(), []);
  });

  it('blocks the step on its environment, running nothing, for a command no kind of the map names', async () => {
    const { run, runs } = setup({
      diff: adding('src/harness.ts', 5, 1),
      kinds: { integration: kindCommand, e2e: 'playwright test {files}' },
      coverage: covered,
    });
    const end = await run();
    assert.equal(end.ending.kind === 'blocked' && end.ending.blockerKind, 'environment');
    assert.match(summaryOf(end), /e2e/);
    assert.deepEqual(runs(), []);
  });

  it('accepts a command for each kind the map names, whichever module lists it', async () => {
    const e2e: Kind = {
      kind: 'e2e',
      paths: ['test/e2e/**/*.test.ts'],
      coverage: { format: 'lcov', path: '.foedrum/tmp/e2e.lcov' },
    };
    const web: TestMapModule & { kinds: Kind[] } = {
      ...calc,
      name: 'web',
      code: ['web/**'],
      tests: { paths: ['web/test/**'] },
      coverage: { format: 'lcov', path: 'web/lcov.info' },
      kinds: [e2e],
    };
    const { run, runs } = setup({
      maps: { [base]: mapOf(calc, web), [tip]: mapOf(calc, web) },
      kinds: { integration: kindCommand, e2e: 'playwright test {files}' },
      diff: adding('test/e2e/login.test.ts', 1, 3),
      coverage: {
        'lcov.info': lcov(record('src/harness.ts', { 5: 1 })),
        'web/lcov.info': lcov(record('web/app.ts', { 1: 1 })),
        '.foedrum/tmp/e2e.lcov': lcov(record('web/app.ts', { 1: 1 })),
      },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(runs(), ['npm test', 'playwright test test/e2e/login.test.ts']);
  });
});

describe('createCheckRunner: a batch that changed no test file of a kind (#1175)', () => {
  it('runs no kind command and reads no kind coverage, as before: regression test', async () => {
    const { run, runs, asked } = setup({
      diff: adding('src/harness.ts', 5, 1) + adding('test/unit/harness.test.ts', 1, 3),
      // No report of the kind: reading one would fail the step.
      coverage: { 'lcov.info': lcov(record('src/harness.ts', { 5: 1 })) },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(runs(), ['npm test']);
    assert.ok(!asked.includes(`coverage ${kindReport}`), asked.join('\n'));
  });

  it('judges a changed line by the test check alone, as before: regression test', async () => {
    const { run } = setup({
      diff: adding('src/harness.ts', 5, 1) + adding('test/unit/harness.test.ts', 1, 3),
      coverage: {
        'lcov.info': lcov(record('src/harness.ts', { 5: 0 })),
        // What an earlier kind run left behind is not read.
        [kindReport]: lcov(record('src/harness.ts', { 5: 3 })),
      },
    });
    const end = await run();
    assert.equal(reasonOf(end), '1 changed line no test runs, all in src/harness.ts: line 5');
  });

  it('runs no kind command for a test file of the kind the batch deleted: regression test', async () => {
    const { run, runs } = setup({
      diff: adding('src/harness.ts', 5, 1) + deleting(harness, 3),
      coverage: { 'lcov.info': lcov(record('src/harness.ts', { 5: 1 })) },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(runs(), ['npm test']);
  });

  it("runs no kind command in a mutant's scratch test run, which names no change: regression test (ADR 0489)", async () => {
    const { runner, runs } = setup({ diff: changedHarness });
    const end = await runner.testRun(
      { repo: 'acme/api', path: worktree },
      [{ module: calc, added: false }],
      deadlineAt,
      new AbortController().signal,
    );
    assert.equal(end.kind, 'ran', end.kind === 'unrun' ? end.why : '');
    assert.deepEqual(runs(), ['npm test']);
  });
});
