// The uncovered-line check (ADR 0274): after a passing test reading in a repository with a test map,
// a changed line no test ran fails the check step, read from the spike's coverage reports and diffs
// (#680) and from small reports of its own, through an injected git, maps, report paths and
// process runner (ADR 0021).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createCheckRunner } from '../../src/checks/check-runner.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { baseMergeKey } from '../../src/engine/base-merge.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import type { StepChecks } from '../../src/engine/recipe-files.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { parseCobertura } from '../../src/formats/cobertura.ts';
import {
  type CoverageFormat,
  mergeReports,
  type ReadCoverage,
} from '../../src/formats/coverage-report.ts';
import { parseLcov } from '../../src/formats/lcov.ts';
import type { BoundedRead } from '../../src/platform/bounded-read.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import type { TestMap, TestMapModule } from '../../src/schemas/test-map.ts';
import type { Git } from '../../src/workspace/git.ts';
import { worktreeAttempt } from '../helpers/worktree-attempt-events.ts';

const worktree = join('/work', 'acme.api', 'attempts', '12-1', 'green', '1');
const clone = join('/work', 'acme.api', 'clone.git');
const ref = { batchId: '12-1', stepId: 'green', attempt: 1 };
const now = new Date('2026-10-31T12:00:00.000Z');
const deadlineAt = '2026-10-31T12:30:00.000Z';
const base = 'a'.repeat(40);
// The commit the check step's worktree started at, which the driver records before it merges the
// base: the merge's first parent, never the branch's tip once a merge made a commit (ADR 0452).
const tip = 'c'.repeat(40);
// The attempt's branch, which holds the merge commit and which the change is read up to.
const head = 'refs/heads/foedrum/12-1/green/1';

const spike = (...parts: string[]): string =>
  readFileSync(join(import.meta.dirname, '..', 'fixtures', 'coverage-spike', ...parts), 'utf8');

// The batch started at the base with its implement step, and its check step runs at its tip.
const events: Event[] = [
  { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt },
  { type: 'batch.recipe_chosen', batchId: '12-1', recipe: 'pale', reason: 'l', source: 'label' },
  { type: 'step.scheduled', batchId: '12-1', stepId: 'implement', attempt: 1, deadlineAt },
  {
    type: 'step.started',
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    worktree: { repo: 'acme/api', path: join(worktree, 'i'), branch: 'b/i', commit: base },
  },
  {
    type: 'step.finished',
    at: '2026-10-15T12:00:00.000Z',
    batchId: '12-1',
    stepId: 'implement',
    attempt: 1,
    outcome: { kind: 'succeeded', output: null },
  },
  { type: 'step.scheduled', ...ref, deadlineAt },
  {
    type: 'step.started',
    at: '2026-10-15T12:00:00.000Z',
    ...ref,
    worktree: { repo: 'acme/api', path: worktree, branch: 'foedrum/12-1/green/1', commit: tip },
  },
];

// The spike's TypeScript sample: one module, Node's LCOV.
const calc: TestMapModule = {
  name: 'calc',
  code: ['src/**'],
  tests: { paths: ['test/**'] },
  testReport: { format: 'tap', path: 'tap.txt' },
  coverage: { format: 'lcov', path: 'lcov.info' },
};
// The spike's C# sample: coverlet's Cobertura, a folder per test project.
const dotnet: TestMapModule = {
  name: 'dotnet',
  code: ['src/**'],
  tests: { projects: [{ path: 'test/Calc.Tests' }, { path: 'test/Text.Tests' }] },
  testReport: { format: 'junit', path: 'test/*/TestResults/junit.xml' },
  coverage: { format: 'cobertura', path: 'test/*/TestResults' },
};
const mapOf = (...modules: TestMapModule[]): MapRead => ({
  kind: 'map',
  map: { derivedFrom: { globs: ['**/package.json'], paths: [] }, modules } satisfies TestMap,
});

/** The LCOV report `text` as the reader gives it, its paths relative. */
const lcov = (text: string): ReadCoverage => parseLcov(text, worktree);
/** The spike's Cobertura reports of a step, merged as the folder reader merges them. */
const cobertura = (step: string): ReadCoverage => {
  const reports = ['Calc.Tests', 'Text.Tests'].map((project) => {
    const read = parseCobertura(spike('cs', step, `${project}.cobertura.xml`), 'C:\\spike\\cs');
    return read.readable ? read.report : assert.fail(read.reason);
  });
  return { readable: true, report: mergeReports(reports) };
};

const setup = ({
  maps = { [base]: mapOf(calc), [tip]: mapOf(calc) } as Record<string, MapRead>,
  diff = '',
  /** The coverage each module's path reads, by path. */
  coverage = {} as Record<string, ReadCoverage>,
  /** The report paths each pattern finds in the worktree. */
  found = {} as Record<string, string[]>,
  /** Why a pattern is refused, by pattern. */
  refused = {} as Record<string, string>,
  testExit = 0,
  started = events,
  /** git's last line of stderr when the diff fails. */
  diffFails = undefined as string | undefined,
  /** The files at the base, or git's last line of stderr when they cannot be listed. */
  atBase = [] as string[] | string,
  platform = 'linux' as NodeJS.Platform,
  /** Why clearing a report path throws, when it does. */
  clearFails = undefined as string | undefined,
  /** Why a pattern is refused once the test check ran, by pattern. */
  refusedAfterRun = {} as Record<string, string>,
  /** The checks of the step. */
  stepRefs = ['test'] as readonly ('test' | 'lint')[],
  /** The coverage a module's path reads in a root, when it depends on the root. */
  coverageIn = undefined as
    | ((format: CoverageFormat, path: string, root: string) => ReadCoverage)
    | undefined,
  /** The worktree's real path, as the check sandbox runs in it. */
  realPath = undefined as ((path: string) => string) | undefined,
  /** What each test report file reads, by file: none is there unless the test says so. */
  testReports = {} as Record<string, BoundedRead>,
  /** The report paths that are folders. */
  folders = [] as string[],
  /** The repository's testChanged line, when it names one (ADR 0242). */
  testChanged = undefined as string | undefined,
  /** The merge commits that are no ancestor of the step's branch: every other one is (ADR 0452). */
  offLine = [] as string[],
  /** The diff of a range `from..to`, when it is not the same for every range. */
  diffOf = undefined as Record<string, string> | undefined,
  /** The attempt of the check step that runs: a later green after an earlier one is attempt 2. */
  attempt = 1,
} = {}) => {
  const asked: string[] = [];
  const exec: ExecProcess = (line) => {
    // testChanged's line runs as the test check's does (ADR 0242).
    const file = line.startsWith('npm test') ? 'npm test' : line;
    asked.push(`run ${file}`);
    const exitCode = file === 'npm test' ? testExit : file === 'npm run lint' ? 1 : 0;
    return Promise.resolve({ exitCode, stdout: '', stderr: '', output: '' });
  };
  const git: Git = async (cwd, args) => {
    assert.equal(cwd, clone);
    if (args.includes('diff')) {
      const range = args.slice(-3, -1).join('..');
      asked.push(`diff ${range}`);
      return diffFails === undefined
        ? { code: 0, stdout: diffOf?.[range] ?? diff, stderr: '' }
        : { code: 128, stdout: '', stderr: `fatal: ${diffFails}\n` };
    }
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
      // A merge commit is on the line to the branch it was made on, never to the commit the
      // worktree started at, which the driver recorded before the merge.
      const onLine =
        args[3] === `refs/heads/foedrum/12-1/green/${attempt}` && !offLine.includes(args[2] ?? '');
      return { code: onLine ? 0 : 1, stdout: '', stderr: '' };
    }
    if (args[0] === 'ls-tree' && args.includes(base)) {
      asked.push('files at the base');
      return typeof atBase === 'string'
        ? { code: 128, stdout: '', stderr: `fatal: ${atBase}\n` }
        : { code: 0, stdout: atBase.map((path) => `${path}\0`).join(''), stderr: '' };
    }
    return { code: 1, stdout: '', stderr: `unexpected git ${args.join(' ')}` };
  };
  const stepChecks: StepChecks = {
    find: (recipe, stepId) => (recipe === 'pale' && stepId === 'green' ? stepRefs : undefined),
    any: () => true,
    proves: () => undefined,
    redProof: () => undefined,
  };
  const runner = createCheckRunner({
    state: () => fold(started),
    checks: stepChecks,
    repositoryChecks: () => ({
      build: null,
      typecheck: null,
      lint: 'npm run lint',
      format: null,
      test: 'npm test',
      ...(testChanged === undefined ? {} : { testChanged }),
    }),
    testReport: () => undefined,
    exec,
    git,
    clone: () => clone,
    reports: {
      clear: (file) => {
        asked.push(`clear ${file}`);
        if (clearFails !== undefined) throw new Error(clearFails);
      },
      read: (file) => {
        asked.push(`read ${file}`);
        return testReports[file] ?? { kind: 'missing' };
      },
    },
    env: { base: {}, forced: {} },
    clock: () => now,
    platform,
    testMap: {
      // The branch holds the same map as the commit the attempt started at (ADR 0452).
      at: async (_repo, commit) =>
        maps[commit.startsWith('refs/heads/') ? tip : commit] ?? { kind: 'none' },
      reports: (pattern) => {
        const why =
          refused[pattern] ??
          (asked.includes('run npm test') ? refusedAfterRun[pattern] : undefined);
        if (why !== undefined) return { refused: why };
        return { paths: found[pattern] ?? [join(worktree, ...pattern.split('/'))] };
      },
      coverage: (format: CoverageFormat, path: string, root: string) => {
        asked.push(`coverage ${format} ${path}`);
        if (coverageIn !== undefined) return coverageIn(format, path, root);
        return coverage[path] ?? { readable: false, reason: `no report at ${path}` };
      },
      ...(realPath === undefined ? {} : { realPath }),
      isFolder: (path: string) => folders.includes(path),
      // The maps' manifests are as they record them: freshness is not this file's (ADR 0282).
      manifests: async () => ({ kind: 'fresh' }),
    },
  });
  const run = () =>
    runner.start({
      ref: { ...ref, attempt },
      limits: { outDoc: { file: 'out.md', schema: undefined as never } },
    }).ended;
  return { run, asked };
};

/** The reason of a failed ending, or a failure of the test. */
const reasonOf = (end: { ending: { kind: string; reason?: string } }): string =>
  end.ending.kind === 'failed' && end.ending.reason !== undefined
    ? end.ending.reason
    : assert.fail(JSON.stringify(end.ending));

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

/** A diff of `file` that replaces its line `at` with another. */
const replacing = (file: string, at: number): string =>
  [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -${at},1 +${at},1 @@`,
    `-old line ${at}`,
    `+line ${at}`,
    '',
  ].join('\n');

/** An LCOV record of `file` with the hits of each line. */
const record = (file: string, hits: Record<number, number>, branches = ''): string =>
  [
    `SF:${file}`,
    ...Object.entries(hits).map(([line, hit]) => `DA:${line},${hit}`),
    branches,
    'end_of_record',
  ].join('\n');

describe('createCheckRunner: the uncovered-line check (ADR 0274)', () => {
  it("fails the green check on the spike's untested RangeError guard", async () => {
    const { run } = setup({
      diff: spike('ts', '2-green', 'step.diff'),
      coverage: { 'lcov.info': lcov(spike('ts', '2-green', 'lcov.info')) },
    });
    const end = await run();
    assert.equal(end.ending.kind, 'failed');
    assert.equal(end.ending.kind === 'failed' && end.ending.retryable, false);
    assert.equal(
      reasonOf(end),
      '3 changed lines no test runs, all in src/calc.ts: lines 12 (branch not taken), 13–14',
    );
  });

  it("fails the green check on the spike's untested OverflowException guard", async () => {
    const { run } = setup({
      maps: { [base]: mapOf(dotnet), [tip]: mapOf(dotnet) },
      diff: spike('cs', '2-green', 'step.diff'),
      coverage: { 'test/*/TestResults': cobertura('2-green') },
    });
    const end = await run();
    assert.equal(
      reasonOf(end),
      '3 changed lines no test runs, all in src/Calc/Calculator.cs: lines 19 (branch not taken), 20–21',
    );
  });

  it('fails a Refactor that changes behaviour on a line no test runs (#645)', async () => {
    const { run } = setup({
      diff: spike('ts', '3-refactor', 'step.diff'),
      coverage: { 'lcov.info': lcov(spike('ts', '3-refactor', 'lcov.info')) },
    });
    const end = await run();
    assert.equal(reasonOf(end), '1 changed line no test runs, all in src/calc.ts: line 14');
  });

  it('fails a changed line whose branch data shows an untaken branch', async () => {
    const { run } = setup({
      diff: adding('src/clamp.ts', 7, 1),
      coverage: {
        'lcov.info': lcov(record('src/clamp.ts', { 7: 2 }, 'BRDA:7,0,0,2\nBRDA:7,0,1,0')),
      },
    });
    const end = await run();
    assert.equal(
      reasonOf(end),
      '1 changed line no test runs, all in src/clamp.ts: line 7 (branch not taken)',
    );
  });

  it("passes a changed line that a test runs, in the union of two modules' reports", async () => {
    const web: TestMapModule = {
      ...calc,
      name: 'web',
      code: ['web/**'],
      tests: { paths: ['web-test/**'] },
      coverage: { format: 'lcov', path: 'web/lcov.info' },
    };
    const { run, asked } = setup({
      maps: { [base]: mapOf(calc, web), [tip]: mapOf(calc, web) },
      diff: adding('src/shared.ts', 3, 2),
      coverage: {
        // calc's tests run line 3, web's line 4, and neither both.
        'lcov.info': lcov(record('src/shared.ts', { 3: 1, 4: 0 })),
        'web/lcov.info': lcov(record('src/shared.ts', { 3: 0, 4: 5 })),
      },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.ok(asked.includes('coverage lcov lcov.info'), asked.join('\n'));
    assert.ok(asked.includes('coverage lcov web/lcov.info'), asked.join('\n'));
  });

  it('does not judge a types-only file Node never loaded, and lists it as not loaded by any test', async () => {
    const { run } = setup({
      diff: adding('src/types.ts', 1, 3),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(end.coverage, { notLoaded: { files: ['src/types.ts'], more: 0 } });
  });

  it('fails a changed file that a Cobertura report lists at 0 hits', async () => {
    const { run } = setup({
      maps: { [base]: mapOf(dotnet), [tip]: mapOf(dotnet) },
      diff: spike('cs', '3-refactor', 'step.diff'),
      coverage: { 'test/*/TestResults': cobertura('3-refactor') },
    });
    const end = await run();
    assert.equal(
      reasonOf(end),
      '3 changed lines no test runs: src/Calc/Calculator.cs: line 22; src/Calc/Legacy.cs: lines 8–9',
    );
  });

  it('lists a changed code file no Cobertura report holds as having no executable lines, without failing (ADR 0288)', async () => {
    const { run } = setup({
      maps: { [base]: mapOf(dotnet), [tip]: mapOf(dotnet) },
      // An interface, a project file: coverlet lists only files with sequence points.
      diff: `${adding('src/Calc/IShape.cs', 4, 2)}${adding('src/Calc/Calc.csproj', 1, 3)}`,
      coverage: { 'test/*/TestResults': cobertura('3-refactor') },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(end.coverage, {
      noLines: { files: ['src/Calc/IShape.cs', 'src/Calc/Calc.csproj'], more: 0 },
    });
  });

  it('lists a changed fixture outside every code area without failing', async () => {
    const { run } = setup({
      diff: adding('fixtures/rates.json', 1, 2),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(end.coverage, { outside: { files: ['fixtures/rates.json'], more: 0 } });
  });

  it('skips a module marked coverage none and says so in the status comment', async () => {
    const legacy: TestMapModule = { ...calc, name: 'legacy', code: ['cfml/**'], coverage: 'none' };
    const { run, asked } = setup({
      maps: { [base]: mapOf(calc, legacy), [tip]: mapOf(calc, legacy) },
      // No report of calc either: reading one would fail the step.
      diff: adding('cfml/index.cfm', 1, 4),
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.ok(asked.includes('run npm test'), asked.join('|'));
    assert.ok(!asked.some((line) => line.startsWith('coverage')), asked.join('|'));
    assert.deepEqual(end.coverage, { unmeasured: ['legacy'] });
    const finished: Event = {
      type: 'step.finished',
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      outcome: { kind: 'succeeded', output: null },
      ...(end.coverage === undefined ? {} : { coverage: end.coverage }),
    };
    const batch = fold([...events, finished]).batches.get('12-1') ?? assert.fail();
    const text = renderStatus(batch, ['implement', 'green']);
    assert.match(text, /- ✅ `green`: done\n {2}- not measured, coverage none: legacy(\n|$)/);
  });

  it('names a run of twelve uncovered lines as one range, with no count of the rest', async () => {
    const hits = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [index + 1, 0]));
    const { run } = setup({
      diff: adding('src/many.ts', 1, 12),
      coverage: { 'lcov.info': lcov(record('src/many.ts', hits)) },
    });
    const end = await run();
    assert.equal(reasonOf(end), '12 changed lines no test runs, all in src/many.ts: lines 1–12');
  });

  it('names a file once with the ranges of its uncovered lines, the lines apart by a covered one', async () => {
    const hits = {
      ...Object.fromEntries(Array.from({ length: 10 }, (_, index) => [index + 1, 1])),
      // 158–159, 249–256 and the single line 300.
      158: 0,
      159: 0,
      ...Object.fromEntries(Array.from({ length: 8 }, (_, index) => [249 + index, 0])),
      300: 0,
    };
    const { run } = setup({
      diff:
        adding('src/harness.ts', 158, 2) +
        adding('src/harness.ts', 249, 8) +
        adding('src/harness.ts', 300, 1),
      coverage: { 'lcov.info': lcov(record('src/harness.ts', hits)) },
    });
    const end = await run();
    assert.equal(
      reasonOf(end),
      '11 changed lines no test runs, all in src/harness.ts: lines 158–159, 249–256, 300',
    );
  });

  it('keeps a line apart from the range beside it when only a branch of it is not taken', async () => {
    const { run } = setup({
      diff: adding('src/clamp.ts', 5, 3),
      coverage: {
        'lcov.info': lcov(
          record('src/clamp.ts', { 5: 0, 6: 3, 7: 0 }, 'BRDA:6,0,0,3\nBRDA:6,0,1,0'),
        ),
      },
    });
    const end = await run();
    assert.equal(
      reasonOf(end),
      '3 changed lines no test runs, all in src/clamp.ts: lines 5, 6 (branch not taken), 7',
    );
  });

  it("names each file once, in the order of the change's files, with its own lines", async () => {
    const { run } = setup({
      diff: adding('src/a.ts', 1, 2) + adding('src/b.ts', 4, 1) + adding('src/c.ts', 9, 3),
      coverage: {
        'lcov.info': lcov(
          [
            record('src/a.ts', { 1: 0, 2: 0 }),
            record('src/b.ts', { 4: 0 }),
            record('src/c.ts', { 9: 0, 10: 1, 11: 0 }),
          ].join('\n'),
        ),
      },
    });
    const end = await run();
    assert.equal(
      reasonOf(end),
      '5 changed lines no test runs: src/a.ts: lines 1–2; src/b.ts: line 4; src/c.ts: lines 9, 11',
    );
  });

  it('a coverage report left from an earlier run is removed before the test runs', async () => {
    const { run, asked } = setup({
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    await run();
    const cleared = asked.indexOf(`clear ${join(worktree, 'lcov.info')}`);
    assert.ok(cleared >= 0, asked.join('\n'));
    assert.ok(cleared < asked.indexOf('run npm test'), asked.join('\n'));
  });

  it('blocks the check step on its environment when a coverage report cannot be cleared', async () => {
    const { run, asked } = setup({
      diff: adding('src/calc.ts', 1, 1),
      refused: { 'lcov.info': 'lcov.info leads out of the worktree' },
    });
    const { ending } = await run();
    assert.deepEqual(ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'a coverage report of the test map cannot be cleared: lcov.info leads out of the worktree',
    });
    assert.ok(!asked.includes('run npm test'), asked.join('\n'));
  });

  it("blocks the check step on its environment when the batch's change cannot be read, keeping its readings", async () => {
    const { run } = setup({ diffFails: 'bad object' });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: 'the change of the batch cannot be read: fatal: bad object',
    });
    assert.deepEqual(
      end.readings?.map((reading) => [reading.check, reading.result]),
      [['test', 'exited']],
    );
  });

  it("fails the check step along its onFail route when a module's coverage report cannot be read", async () => {
    const { run } = setup({ diff: adding('src/calc.ts', 1, 1) });
    const end = await run();
    assert.equal(
      reasonOf(end),
      'the coverage report of module "calc" cannot be read: no report at lcov.info',
    );
    assert.deepEqual(
      end.readings?.map((reading) => [reading.check, reading.result]),
      [['test', 'exited']],
    );
  });

  it('reads no coverage of a base module whose every file the batch deleted', async () => {
    const legacy: TestMapModule = {
      ...calc,
      name: 'legacy',
      code: ['legacy/**'],
      tests: { paths: ['legacy-test/**'] },
      coverage: { format: 'lcov', path: 'legacy/lcov.info' },
    };
    const gone = [
      'diff --git a/legacy/old.ts b/legacy/old.ts',
      'deleted file mode 100644',
      '--- a/legacy/old.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-gone',
      '',
    ].join('\n');
    const { run, asked } = setup({
      maps: { [base]: mapOf(calc, legacy), [tip]: mapOf(calc, legacy) },
      diff: `${adding('src/calc.ts', 1, 1)}${gone}`,
      atBase: ['src/calc.ts', 'legacy/old.ts'],
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.ok(asked.includes('files at the base'), asked.join('\n'));
    assert.ok(!asked.includes('coverage lcov legacy/lcov.info'), asked.join('\n'));
  });

  it("blocks the check step on its environment when the base's files cannot be listed", async () => {
    const gone = [
      'diff --git a/src/old.ts b/src/old.ts',
      '--- a/src/old.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-gone',
      '',
    ].join('\n');
    const { run } = setup({ diff: gone, atBase: 'not a tree' });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `the files of ${base} cannot be read: fatal: not a tree`,
    });
  });

  it('finds a changed file in a report that names it in another case where the file system folds case', async () => {
    const { run } = setup({
      platform: 'win32',
      diff: adding('src/Calc.ts', 2, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 2: 0 })) },
    });
    const end = await run();
    assert.equal(reasonOf(end), '1 changed line no test runs, all in src/Calc.ts: line 2');
  });

  it("judges the change from where the batch starts to the step's tip: regression test", async () => {
    const { run, asked } = setup({
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    await run();
    // The branch, which holds the merge a check step's batch made before it, not the commit its
    // worktree started at (ADR 0452).
    assert.deepEqual(
      asked.filter((line) => line.startsWith('diff')),
      [`diff ${base}..${head}`],
    );
  });

  it('judges the change from the base the batch merged (ADR 0164): regression test', async () => {
    const merged = 'e'.repeat(40);
    const key = effectKey.encode(
      baseMergeKey({ batchId: '12-1', stepId: 'implement', attempt: 1 }),
    );
    const { run, asked } = setup({
      started: [
        ...events,
        { type: 'effect.applied', key, result: { base: merged, merged: 'f'.repeat(40) } },
      ],
      maps: { [merged]: mapOf(calc), [tip]: mapOf(calc) },
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    await run();
    assert.deepEqual(
      asked.filter((line) => line.startsWith('diff')),
      [`diff ${merged}..${head}`],
    );
  });

  describe('after a merge of the base that gained code of its own (ADR 0452)', () => {
    const merged = 'e'.repeat(40);
    const mergeKey = effectKey.encode(
      baseMergeKey({ batchId: '12-1', stepId: 'implement', attempt: 1 }),
    );
    const merge = { base: merged, merged: 'f'.repeat(40) };
    const maps = { [base]: mapOf(calc), [merged]: mapOf(calc), [tip]: mapOf(calc) };
    // The base changed line 1 of src/base.ts, which the batch left alone, and no test runs it;
    // line 2 of src/calc.ts is the batch's own.
    const gained = replacing('src/base.ts', 1);
    const own = adding('src/calc.ts', 2, 1);
    const diffOf = {
      // The batch's start against the branch: what the base gained counts as the batch's.
      [`${base}..${head}`]: gained + own,
      [`${merged}..${head}`]: own,
      // The merged base against the commit before the merge, which lacks the merge: the base's
      // change, seen backwards, and none of the batch's own.
      [`${merged}..${tip}`]: gained,
      [`${base}..${tip}`]: own,
    };

    it('passes the batch on its own covered change when the base gained a line no test runs', async () => {
      const { run, asked } = setup({
        started: [...events, { type: 'effect.applied', key: mergeKey, result: merge }],
        maps,
        diffOf,
        coverage: {
          'lcov.info': lcov(
            [record('src/base.ts', { 1: 0 }), record('src/calc.ts', { 2: 3 })].join('\n'),
          ),
        },
      });
      const end = await run();
      assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
      assert.deepEqual(
        asked.filter((line) => line.startsWith('diff')),
        [`diff ${merged}..${head}`],
      );
    });

    it('still fails the batch on a line of its own that no test runs', async () => {
      const { run } = setup({
        started: [...events, { type: 'effect.applied', key: mergeKey, result: merge }],
        maps,
        diffOf,
        coverage: {
          'lcov.info': lcov(
            [record('src/base.ts', { 1: 0 }), record('src/calc.ts', { 2: 0 })].join('\n'),
          ),
        },
      });
      const end = await run();
      assert.equal(reasonOf(end), '1 changed line no test runs, all in src/calc.ts: line 2');
    });

    it("judges from where the batch started when the merge is of a failed attempt's branch, not on the line to the branch", async () => {
      const { run, asked } = setup({
        started: [...events, { type: 'effect.applied', key: mergeKey, result: merge }],
        offLine: [merge.merged],
        maps,
        diffOf,
        coverage: {
          'lcov.info': lcov(
            [record('src/base.ts', { 1: 1 }), record('src/calc.ts', { 2: 3 })].join('\n'),
          ),
        },
      });
      const end = await run();
      assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
      assert.deepEqual(
        asked.filter((line) => line.startsWith('diff')),
        [`diff ${base}..${head}`],
      );
    });
  });

  // A later green runs the tests closest to the files changed since the tree an earlier green
  // passed, so a line an earlier round added was not necessarily run by it (#1477, ADR 0540).
  describe('a green that runs after a green that passed (#1477)', () => {
    const later = 'd'.repeat(40);
    const laterHead = 'refs/heads/foedrum/12-1/green/2';
    const passed = { kind: 'succeeded', output: null } as const;
    const failed = { kind: 'failed', retryable: false, reason: 'the check "test" failed' } as const;
    const finishedGreen1 = (outcome: StepOutcome): Event => ({
      type: 'step.finished',
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      outcome,
    });
    /** The events of the second green, after the first ended as `outcome`. */
    const afterFirst = (outcome: StepOutcome): Event[] => [
      ...events,
      finishedGreen1(outcome),
      ...worktreeAttempt('green', 2, later),
    ];
    // The batch added lines 1–2 of src/calc.ts in an earlier round, which the first green ran, and
    // line 5 in the round after it.
    const batch = [
      'diff --git a/src/calc.ts b/src/calc.ts',
      '--- a/src/calc.ts',
      '+++ b/src/calc.ts',
      '@@ -0,0 +1,2 @@',
      '+line 1',
      '+line 2',
      '@@ -2,0 +5,1 @@',
      '+line 5',
      '',
    ].join('\n');
    const round = adding('src/calc.ts', 5, 1);
    const diffs = {
      [`${base}..${laterHead}`]: batch,
      // The passing green's tree, the commit it started at, to the branch of the second green.
      [`${tip}..${laterHead}`]: round,
    };
    const laterGreen = (hits: Record<number, number>, started: Event[] = afterFirst(passed)) =>
      setup({
        started,
        attempt: 2,
        testChanged: 'npm test --since {base}',
        diffOf: diffs,
        coverage: { 'lcov.info': lcov(record('src/calc.ts', hits)) },
      }).run();

    it("passes a line an earlier round added that this green's tests did not run", async () => {
      const end = await laterGreen({ 1: 0, 2: 0, 5: 3 });
      assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    });

    it('names only the lines the round added when it and an earlier round left lines no test runs', async () => {
      const end = await laterGreen({ 1: 0, 2: 0, 5: 0 });
      assert.equal(reasonOf(end), '1 changed line no test runs, all in src/calc.ts: line 5');
    });

    it('still fails a line the round added that no test runs, the earlier rounds lines run: regression test', async () => {
      const end = await laterGreen({ 1: 2, 2: 2, 5: 0 });
      assert.equal(reasonOf(end), '1 changed line no test runs, all in src/calc.ts: line 5');
    });

    it("judges the whole batch's change after a green that failed: regression test", async () => {
      const end = await laterGreen({ 1: 0, 2: 0, 5: 3 }, afterFirst(failed));
      assert.equal(reasonOf(end), '2 changed lines no test runs, all in src/calc.ts: lines 1–2');
    });

    it('leaves out the files the base gained, which the round since the passing tree holds but the batch does not: regression test', async () => {
      const merge = { base: 'e'.repeat(40), merged: 'f'.repeat(40) };
      const key = effectKey.encode(baseMergeKey({ ...ref, attempt: 2 }));
      const { run } = setup({
        started: [...afterFirst(passed), { type: 'effect.applied', key, result: merge }],
        attempt: 2,
        testChanged: 'npm test --since {base}',
        maps: { [base]: mapOf(calc), [merge.base]: mapOf(calc), [tip]: mapOf(calc) },
        diffOf: {
          // The merged base to the branch holds the batch's own change only.
          [`${merge.base}..${laterHead}`]: batch,
          [`${tip}..${laterHead}`]: replacing('src/base.ts', 1) + round,
        },
        coverage: {
          'lcov.info': lcov(
            [record('src/base.ts', { 1: 0 }), record('src/calc.ts', { 1: 1, 2: 1, 5: 1 })].join(
              '\n',
            ),
          ),
        },
      });
      const end = await run();
      assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    });
  });

  it('lists ten files not loaded by any test and counts the rest: regression test', async () => {
    const files = Array.from({ length: 12 }, (_, index) => `src/t${index + 10}.ts`);
    const { run } = setup({
      diff: files.map((file) => adding(file, 1, 1)).join(''),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(end.coverage, { notLoaded: { files: files.slice(0, 10), more: 2 } });
  });

  it('reads no coverage for a change only to a test area: regression test', async () => {
    const { run, asked } = setup({ diff: adding('test/calc.test.ts', 1, 3) });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(end.coverage, undefined);
    assert.ok(asked.includes('run npm test'), asked.join('|'));
    assert.ok(!asked.some((line) => line.startsWith('coverage')), asked.join('|'));
  });

  it('blocks the check step on its environment when a coverage report cannot be removed: regression test', async () => {
    const { run, asked } = setup({ diff: adding('src/calc.ts', 1, 1), clearFails: 'EBUSY' });
    const { ending } = await run();
    assert.deepEqual(ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'a coverage report of the test map cannot be cleared: lcov.info cannot be cleared: EBUSY',
    });
    assert.ok(asked.includes(`clear ${join(worktree, 'lcov.info')}`), asked.join('|'));
    assert.ok(!asked.includes('run npm test'), asked.join('|'));
  });

  it("shows the files not loaded under the check step's line: regression test", () => {
    const finished: Event = {
      type: 'step.finished',
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      outcome: { kind: 'succeeded', output: null },
      coverage: { notLoaded: { files: ['src/types.ts'], more: 2 } },
    };
    const batch = fold([...events, finished]).batches.get('12-1') ?? assert.fail();
    const text = renderStatus(batch, ['implement', 'green']);
    assert.match(
      text,
      /- ✅ `green`: done\n {2}- not loaded by any test: src\/types\.ts and 2 more(\n|$)/,
    );
  });

  it('shows the files outside every code area of a passed check as information, not as a finding', () => {
    const finished: Event = {
      type: 'step.finished',
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      outcome: { kind: 'succeeded', output: null },
      coverage: { outside: { files: ['fixtures/rates.json'], more: 1 } },
    };
    const batch = fold([...events, finished]).batches.get('12-1') ?? assert.fail();
    const text = renderStatus(batch, ['implement', 'green']);
    assert.match(
      text,
      /- ✅ `green`: done\n {2}- for information, changed files outside every code area \(they never fail the check\): fixtures\/rates\.json and 1 more(\n|$)/,
    );
    assert.doesNotMatch(text, /- outside every code area:/);
  });

  it('shows the files outside every code area of a failed check under their own words, after the failure', () => {
    const finished: Event = {
      type: 'step.finished',
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      outcome: {
        kind: 'failed',
        retryable: false,
        reason: '3 changed lines no test runs, all in src/calc.ts: lines 1–3',
      },
      coverage: { outside: { files: ['docs/adr/0001-a.md'], more: 0 } },
    };
    const batch = fold([...events, finished]).batches.get('12-1') ?? assert.fail();
    const text = renderStatus(batch, ['implement', 'green']);
    assert.match(
      text,
      /- ❌ `green`: attempt 1 failed: 3 changed lines no test runs, all in src\/calc\.ts: lines 1–3\n {2}- for information, changed files outside every code area \(they never fail the check\): docs\/adr\/0001-a\.md(\n|$)/,
    );
    assert.doesNotMatch(text, /- outside every code area:/);
  });

  it('records a listing of a long and a blank file name that step.finished admits', async () => {
    const long = `fixtures/${'a'.repeat(1200)}.json`;
    const { run } = setup({
      diff: `${adding(long, 1, 1)}${adding('   ', 1, 1)}`,
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(end.coverage?.outside?.files, [long.slice(0, 1000), '(a name of blanks)']);
    const finished = {
      type: 'step.finished',
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      outcome: end.ending,
      coverage: end.coverage,
    };
    assert.equal(Event.safeParse(finished).success, true);
  });

  it("blocks the check step on its environment when a module's coverage report path is refused after the run", async () => {
    const why = 'lcov.info leads out of the worktree';
    const { run } = setup({
      diff: adding('src/calc.ts', 1, 1),
      refusedAfterRun: { 'lcov.info': why },
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `the coverage report of module "calc" cannot be looked for: ${why}`,
    });
  });

  it("blocks the check step on its environment when a module's coverage report is past what is read", async () => {
    const reason = 'lcov.info: it is larger than 16777216 bytes';
    const { run } = setup({
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': { readable: false, reason, environment: true } },
    });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `the coverage report of module "calc" cannot be read: ${reason}`,
    });
  });

  it("keeps a later check's failure as the step's ending", async () => {
    const { run } = setup({
      stepRefs: ['test', 'lint'],
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 0 })) },
    });
    const end = await run();
    assert.equal(end.ending.kind, 'failed');
    assert.match(end.ending.kind === 'failed' ? end.ending.reason : '', /npm run lint/);
  });

  it('reads a coverage report that names the worktree by its real path, as the check sandbox runs it', async () => {
    const real = (path: string): string => `/private${path.replaceAll('\\', '/')}`;
    const { run } = setup({
      realPath: real,
      diff: adding('src/calc.ts', 1, 1),
      // The report names its files by the real path of the worktree, as a run started there does.
      coverageIn: (_format, _path, root) =>
        parseLcov(`SF:${real(worktree)}/src/calc.ts\nDA:1,0\nend_of_record\n`, root),
    });
    const end = await run();
    assert.equal(
      end.ending.kind === 'failed' ? end.ending.reason : JSON.stringify(end.ending),
      '1 changed line no test runs, all in src/calc.ts: line 1',
    );
  });

  it("clears the coverage report of a module only the base's map lists: regression test", async () => {
    const old: TestMapModule = {
      ...calc,
      name: 'old',
      code: ['old/**'],
      tests: { paths: ['old-test/**'] },
      coverage: { format: 'lcov', path: 'old/lcov.info' },
    };
    const { run, asked } = setup({
      maps: { [base]: mapOf(calc, old), [tip]: mapOf(calc) },
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    await run();
    const cleared = asked.indexOf(`clear ${join(worktree, 'old', 'lcov.info')}`);
    assert.ok(cleared >= 0, asked.join('|'));
    assert.ok(cleared < asked.indexOf('run npm test'), asked.join('|'));
  });

  it("judges a changed file only by a report's file of its own case where the file system tells case apart: regression test", async () => {
    const { run } = setup({
      platform: 'linux',
      diff: adding('src/Calc.ts', 2, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 2: 0 })) },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(end.coverage, { notLoaded: { files: ['src/Calc.ts'], more: 0 } });
  });

  it("shows the coverage lines of the check step's latest finished attempt only: regression test", () => {
    const first: Event = {
      type: 'step.finished',
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      outcome: { kind: 'failed', retryable: true, reason: 'the check "test" (npm test) failed' },
      coverage: { notLoaded: { files: ['src/types.ts'], more: 0 } },
    };
    const again = { ...ref, attempt: 2 };
    const later: Event[] = [
      { type: 'step.scheduled', ...again, deadlineAt },
      {
        type: 'step.started',
        at: '2026-10-15T12:00:00.000Z',
        ...again,
        worktree: { repo: 'acme/api', path: worktree, branch: 'foedrum/12-1/green/2', commit: tip },
      },
      {
        type: 'step.finished',
        at: '2026-10-15T12:00:00.000Z',
        ...again,
        outcome: { kind: 'succeeded', output: null },
      },
    ];
    const batch = fold([...events, first, ...later]).batches.get('12-1') ?? assert.fail();
    const text = renderStatus(batch, ['implement', 'green']);
    assert.match(text, /- ✅ `green`/);
    assert.doesNotMatch(text, /not loaded by any test/);
  });

  it("shows a code file with no executable lines in any report under the check step's line (ADR 0288)", () => {
    const finished: Event = {
      type: 'step.finished',
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      outcome: { kind: 'succeeded', output: null },
      coverage: { noLines: { files: ['src/Calc/IShape.cs'], more: 0 } },
    };
    const batch = fold([...events, finished]).batches.get('12-1') ?? assert.fail();
    const text = renderStatus(batch, ['implement', 'green']);
    assert.match(
      text,
      /- ✅ `green`: done\n {2}- no executable lines in any report: src\/Calc\/IShape\.cs(\n|$)/,
    );
  });

  it('leaves a listed file name that looks like a secret out of the status comment', () => {
    const token = ['ghp', 'A1b2'.repeat(9)].join('_');
    const finished: Event = {
      type: 'step.finished',
      at: '2026-10-15T12:00:00.000Z',
      ...ref,
      outcome: { kind: 'succeeded', output: null },
      coverage: { notLoaded: { files: [`src/${token}.ts`], more: 0 } },
    };
    const batch = fold([...events, finished]).batches.get('12-1') ?? assert.fail();
    const text = renderStatus(batch, ['implement', 'green']);
    assert.doesNotMatch(text, /ghp|A1b2/);
    assert.match(
      text,
      /- not loaded by any test: \\\[left out: a text of step green that looks like a secret\\\]/,
    );
  });

  it("blocks the check step on its environment when an untouched module's coverage report cannot be read", async () => {
    const web: TestMapModule = {
      ...calc,
      name: 'web',
      code: ['web/**'],
      tests: { paths: ['web-test/**'] },
      coverage: { format: 'lcov', path: 'web/lcov.info' },
    };
    const { run } = setup({
      maps: { [base]: mapOf(calc, web), [tip]: mapOf(calc, web) },
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    const end = await run();
    assert.deepEqual(end.ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'the coverage report of module "web" at web/lcov.info cannot be read, though the change touches none of its code: no report at web/lcov.info',
    });
  });

  it('reads no coverage of an untouched module after a run of testChanged, which may not run its tests (ADR 0242)', async () => {
    const web: TestMapModule = {
      ...calc,
      name: 'web',
      code: ['web/**'],
      tests: { paths: ['web-test/**'] },
      coverage: { format: 'lcov', path: 'web/lcov.info' },
    };
    const { run } = setup({
      maps: { [base]: mapOf(calc, web), [tip]: mapOf(calc, web) },
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
      testChanged: 'npm test -- --changed {base}',
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('still fails a changed line no test ran in a module the change touches after a run of testChanged (ADR 0242)', async () => {
    const web: TestMapModule = {
      ...calc,
      name: 'web',
      code: ['web/**'],
      tests: { paths: ['web-test/**'] },
      coverage: { format: 'lcov', path: 'web/lcov.info' },
    };
    const { run } = setup({
      maps: { [base]: mapOf(calc, web), [tip]: mapOf(calc, web) },
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 0 })) },
      testChanged: 'npm test -- --changed {base}',
    });
    const end = await run();
    assert.equal(end.ending.kind, 'failed');
    assert.equal(
      end.ending.kind === 'failed' ? end.ending.reason : '',
      '1 changed line no test runs, all in src/calc.ts: line 1',
    );
  });

  it('fails a new code file no test reaches, with the empty LCOV of a run of testChanged that ran no test (#1344)', async () => {
    const { run } = setup({
      diff: adding('src/calc.ts', 1, 3),
      coverage: { 'lcov.info': lcov('') },
      testChanged: 'npm test -- --changed {base}',
    });
    const end = await run();
    assert.equal(end.ending.kind, 'failed');
    assert.equal(reasonOf(end), '3 changed lines no test runs, all in src/calc.ts: lines 1–3');
  });

  it('names only the code files of the change when the LCOV is empty, and lists a fixture as outside (#1344)', async () => {
    const { run } = setup({
      diff: `${adding('src/calc.ts', 4, 2)}${adding('fixtures/rates.json', 1, 2)}`,
      coverage: { 'lcov.info': lcov('') },
      testChanged: 'npm test -- --changed {base}',
    });
    const end = await run();
    assert.equal(reasonOf(end), '2 changed lines no test runs, all in src/calc.ts: lines 4–5');
    assert.deepEqual(end.coverage, { outside: { files: ['fixtures/rates.json'], more: 0 } });
  });

  it('passes a change to a fixture alone, and reads neither report: regression test', async () => {
    const { run, asked } = setup({
      diff: adding('fixtures/rates.json', 1, 2),
      testChanged: 'npm test -- --changed {base}',
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.ok(!asked.some((line) => line.startsWith('coverage ')), asked.join('\n'));
  });

  it("refuses to clear a coverage path that names git's own files or every top folder", async () => {
    for (const [path, why] of [
      ['.git', ".git is git's own, never a report"],
      ['src/.git/x', "src/.git/x is git's own, never a report"],
      ['*', '* names every top folder of the worktree'],
    ] as const) {
      const odd: TestMapModule = { ...calc, coverage: { format: 'lcov', path } };
      const { run, asked } = setup({
        maps: { [base]: mapOf(calc), [tip]: mapOf(odd) },
        diff: adding('src/calc.ts', 1, 1),
      });
      const end = await run();
      assert.deepEqual(end.ending, {
        kind: 'blocked',
        blockerKind: 'environment',
        summary: `a coverage report of the test map cannot be cleared: ${why}`,
      });
      assert.ok(!asked.some((line) => line.startsWith('clear')), asked.join('|'));
    }
  });

  it('a test reading in a repository with no test map passes as today: regression test', async () => {
    const { run, asked } = setup({ maps: {}, diff: adding('src/calc.ts', 1, 1) });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.equal(end.coverage, undefined);
    assert.deepEqual(asked, ['run npm test']);
  });
});

describe('createCheckRunner: a skip the batch added fails the green check (ADR 0274, #727)', () => {
  // pytest's JUnit, which places a skip on its line: node's reporters do not (#709).
  const junit: TestMapModule = { ...calc, testReport: { format: 'junit', path: 'junit.xml' } };
  const junitMaps = { [base]: mapOf(junit), [tip]: mapOf(junit) };
  const junitFile = join(worktree, 'junit.xml');
  const skippedAt = (line: number): Record<string, BoundedRead> => ({
    [junitFile]: {
      kind: 'text',
      text: `<testsuites>
  <testcase name="clamps above" file="test/calc.test.ts" line="3"/>
  <testcase name="clamps below" file="test/calc.test.ts" line="${line}"><skipped/></testcase>
</testsuites>`,
    },
  });

  it('fails a green check whose report places a skip in a line the batch added', async () => {
    const { run } = setup({
      maps: junitMaps,
      diff: adding('test/calc.test.ts', 5, 2),
      testReports: skippedAt(6),
    });
    const end = await run();
    assert.equal(end.ending.kind === 'failed' && end.ending.retryable, false);
    assert.equal(
      reasonOf(end),
      'test "clamps below" is skipped at test/calc.test.ts:6, a line the batch added: a change may not skip a test it was proven by',
    );
  });

  it('passes a green check whose skip sits on a base line', async () => {
    const { run, asked } = setup({
      maps: junitMaps,
      diff: adding('test/calc.test.ts', 5, 2),
      testReports: skippedAt(2),
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.ok(asked.includes(`read ${junitFile}`), asked.join('|'));
  });

  it('names the skip the batch added before a changed line no test runs', async () => {
    const { run } = setup({
      maps: junitMaps,
      diff: adding('test/calc.test.ts', 5, 2) + adding('src/calc.ts', 12, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 12: 0 })) },
      testReports: skippedAt(5),
    });
    const end = await run();
    assert.equal(
      reasonOf(end),
      'test "clamps below" is skipped at test/calc.test.ts:5, a line the batch added: a change may not skip a test it was proven by',
    );
  });

  it('a green check whose report holds no skip reads its coverage and names the lines by file', async () => {
    const passing =
      '<testsuites><testcase name="clamps" file="test/calc.test.ts" line="5"/></testsuites>';
    const { run } = setup({
      maps: junitMaps,
      diff: spike('ts', '2-green', 'step.diff'),
      coverage: { 'lcov.info': lcov(spike('ts', '2-green', 'lcov.info')) },
      testReports: { [junitFile]: { kind: 'text', text: passing } },
    });
    const end = await run();
    assert.equal(
      reasonOf(end),
      '3 changed lines no test runs, all in src/calc.ts: lines 12 (branch not taken), 13–14',
    );
  });

  it('neither clears nor reads a TRX test report at green, which no reader reads: regression test', async () => {
    const trx: TestMapModule = { ...calc, testReport: { format: 'trx', path: 'results.trx' } };
    const trxFile = join(worktree, 'results.trx');
    const { run, asked } = setup({
      maps: { [base]: mapOf(trx), [tip]: mapOf(trx) },
      diff: adding('test/calc.test.ts', 5, 2),
      testReports: { [trxFile]: { kind: 'text', text: '<TestRun/>' } },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.ok(asked.includes('run npm test'), asked.join('|'));
    assert.ok(!asked.some((line) => line.endsWith(trxFile)), asked.join('|'));
  });

  it('a test report left from an earlier run is removed before the green test runs', async () => {
    const { run, asked } = setup({ maps: junitMaps, diff: adding('test/calc.test.ts', 5, 2) });
    await run();
    const cleared = asked.indexOf(`clear ${junitFile}`);
    assert.ok(cleared >= 0, asked.join('|'));
    assert.ok(cleared < asked.indexOf('run npm test'), asked.join('|'));
  });

  it('blocks the green check on its environment when a test report cannot be cleared', async () => {
    const { run, asked } = setup({
      maps: junitMaps,
      diff: adding('test/calc.test.ts', 5, 2),
      refused: { 'junit.xml': 'junit.xml leads out of the worktree' },
    });
    const { ending } = await run();
    assert.deepEqual(ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary:
        'a test report of the test map cannot be cleared: junit.xml leads out of the worktree',
    });
    assert.ok(!asked.includes('run npm test'), asked.join('|'));
  });

  it('fails the green check along its onFail route when a test report cannot be read', async () => {
    const { run } = setup({
      maps: junitMaps,
      diff: adding('test/calc.test.ts', 5, 2),
      testReports: { [junitFile]: { kind: 'unread', reason: 'it is past 16 MiB' } },
    });
    const end = await run();
    assert.equal(
      reasonOf(end),
      'the test report junit.xml of module "calc" cannot be read: it is past 16 MiB',
    );
  });

  it('blocks the green check on its environment when a test report pattern names a folder', async () => {
    const { run } = setup({
      maps: junitMaps,
      diff: adding('test/calc.test.ts', 5, 2),
      folders: [junitFile],
    });
    const { ending } = await run();
    assert.equal(ending.kind === 'blocked' && ending.blockerKind, 'environment');
    assert.match(
      ending.kind === 'blocked' ? ending.summary : '',
      /^the test report pattern junit\.xml of module "calc" names a folder, junit\.xml:/,
    );
  });

  it("places a skip the run names by the worktree's real path, as the check sandbox runs it: regression test", async () => {
    const real = join('/private', 'work', 'real');
    const skip = `<testsuites>
  <testcase name="clamps below" file="${join(real, 'test', 'calc.test.ts')}" line="5"><skipped/></testcase>
</testsuites>`;
    const { run } = setup({
      maps: junitMaps,
      diff: adding('test/calc.test.ts', 5, 2),
      testReports: { [junitFile]: { kind: 'text', text: skip } },
      realPath: () => real,
    });
    const end = await run();
    assert.equal(
      reasonOf(end),
      'test "clamps below" is skipped at test/calc.test.ts:5, a line the batch added: a change may not skip a test it was proven by',
    );
  });

  it("places a report's relative skip only in a test file of its own module: regression test", async () => {
    const web: TestMapModule = {
      ...junit,
      name: 'web',
      code: ['web/**'],
      tests: { paths: ['web-test/**'] },
      testReport: { format: 'junit', path: 'web.xml' },
      coverage: 'none',
    };
    // calc's report names a relative calc.test.ts, which only web's added test file ends with.
    const skip = `<testsuites>
  <testcase name="later" file="calc.test.ts" line="5"><skipped/></testcase>
</testsuites>`;
    const { run } = setup({
      maps: { [base]: mapOf(junit, web), [tip]: mapOf(junit, web) },
      diff: adding('web-test/calc.test.ts', 5, 2),
      testReports: { [junitFile]: { kind: 'text', text: skip } },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('blocks the green check on its environment when a test report pattern is refused after the run: regression test', async () => {
    const why = 'junit.xml leads out of the worktree';
    const { run, asked } = setup({
      maps: junitMaps,
      diff: adding('test/calc.test.ts', 5, 2),
      refusedAfterRun: { 'junit.xml': why },
    });
    const { ending } = await run();
    assert.ok(asked.includes('run npm test'), asked.join('|'));
    assert.deepEqual(ending, {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `the test report of module "calc" cannot be looked for: ${why}`,
    });
  });

  it('fails the green check along its onFail route when a test report is not JUnit XML: regression test', async () => {
    const { run } = setup({
      maps: junitMaps,
      diff: adding('test/calc.test.ts', 5, 2),
      testReports: { [junitFile]: { kind: 'text', text: 'TAP version 13' } },
    });
    const end = await run();
    assert.match(reasonOf(end), /^the test report junit\.xml of module "calc" is not JUnit XML: /);
  });

  it('passes a green check whose report places a skip in a code file the batch added a line to: only a separate test file is judged', async () => {
    const inCode = `<testsuites>
  <testcase name="clamps inline" file="src/calc.ts" line="12"><skipped/></testcase>
</testsuites>`;
    const { run } = setup({
      maps: junitMaps,
      diff: adding('src/calc.ts', 12, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 12: 1 })) },
      testReports: { [junitFile]: { kind: 'text', text: inCode } },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('reads no test report of a module whose tests the change touches none of', async () => {
    const web: TestMapModule = {
      ...junit,
      name: 'web',
      code: ['web/**'],
      tests: { paths: ['web-test/**'] },
      testReport: { format: 'junit', path: 'web.xml' },
      coverage: 'none',
    };
    const webFile = join(worktree, 'web.xml');
    const { run, asked } = setup({
      maps: { [base]: mapOf(junit, web), [tip]: mapOf(junit, web) },
      diff: adding('test/calc.test.ts', 5, 2),
      testReports: { [webFile]: { kind: 'unread', reason: 'it is past 16 MiB' } },
    });
    const { ending } = await run();
    assert.deepEqual(ending, { kind: 'succeeded', output: null });
    // The green check reads after the change; the reads before it are for staleness (ADR 0282).
    const diffAt = asked.findIndex((line) => line.startsWith('diff '));
    assert.ok(diffAt >= 0, asked.join('|'));
    const green = asked.slice(diffAt);
    assert.ok(green.includes(`read ${junitFile}`), asked.join('|'));
    assert.ok(!green.includes(`read ${webFile}`), asked.join('|'));
  });

  it('reads no test report when the batch adds no line to a separate test file', async () => {
    const { run, asked } = setup({
      maps: junitMaps,
      diff: adding('src/calc.ts', 12, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 12: 1 })) },
      testReports: { [junitFile]: { kind: 'text', text: 'not JUnit' } },
    });
    const end = await run();
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    // The green check reads after the change; the reads before it are for staleness (ADR 0282).
    const diffAt = asked.findIndex((line) => line.startsWith('diff '));
    assert.ok(diffAt >= 0, asked.join('|'));
    const green = asked.slice(diffAt);
    assert.ok(!green.includes(`read ${junitFile}`), asked.join('|'));
  });
});
