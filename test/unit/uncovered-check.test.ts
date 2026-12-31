// The uncovered-line check of a check step, through createUncoveredCheck alone on
// fakes: what the factory reads and how it ends the step. judgeCoverage's own cases are
// empty-report-judgement.test.ts's and uncovered-reason.test.ts's.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { moduleReports, type ReportFiles } from '../../src/checks/module-reports.ts';
import { readingOn } from '../../src/checks/setup.ts';
import type { MapRead } from '../../src/checks/test-map.ts';
import { createUncoveredCheck } from '../../src/checks/uncovered-check.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import type { CoverageFormat, ReadCoverage } from '../../src/formats/coverage-report.ts';
import { parseLcov } from '../../src/formats/lcov.ts';
import type { BoundedRead } from '../../src/platform/bounded-read.ts';
import type { GravityReading } from '../../src/schemas/events.ts';
import type { TestMap, TestMapModule } from '../../src/schemas/test-map.ts';
import type { GitResult } from '../../src/workspace/git.ts';
import { fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { cappedGit, largeBinaries, narrowedDiff } from '../helpers/capped-git.ts';

const worktree = join('/work', 'acme.api', 'attempts', '12-1', 'green', '1');
const clone = join('/work', 'acme.api', 'clone.git');
const base = 'a'.repeat(40);
/** The commit the step's worktree started at: the branch holds the base merge made after it. */
const tip = 'c'.repeat(40);
const branch = 'foedrum/12-1/green/1';
/** What the change is read up to: the attempt's branch, never the commit it started at. */
const head = `refs/heads/${branch}`;
const where = { repo: 'acme/api', path: worktree, branch, commit: tip };

const calc: TestMapModule = {
  name: 'calc',
  code: ['src/**'],
  tests: { paths: ['test/**'] },
  testReport: { format: 'tap', path: 'tap.txt' },
  coverage: { format: 'lcov', path: 'lcov.info' },
};
const web: TestMapModule = {
  ...calc,
  name: 'web',
  code: ['web/**'],
  tests: { paths: ['web-test/**'] },
  coverage: { format: 'lcov', path: 'web/lcov.info' },
};
/** A module whose test report is JUnit, which places a skip on its line. */
const junit: TestMapModule = { ...calc, testReport: { format: 'junit', path: 'junit.xml' } };
const mapOf = (...modules: TestMapModule[]): TestMap => ({
  derivedFrom: { globs: ['**/package.json'], paths: [] },
  modules,
});
const read = (map: TestMap): MapRead => ({ kind: 'map', map });

const exited = { exitCode: 0, stdout: '', stderr: '', output: '', durationMs: 0 };
/** The reading of a passing test check, whole or `testChanged`'s. */
const testReading = (changed = false) =>
  readingOn(
    changed
      ? { kind: 'run', check: 'test', changed: true, command: 'npm test -- --changed' }
      : { kind: 'run', check: 'test', command: 'npm test' },
    exited,
    false,
  );
const passedWith = (...readings: GravityReading[]): AttemptEnd => ({
  ending: { kind: 'succeeded', output: null },
  readings,
});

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
/** A diff that deletes `file`. */
const deleting = (file: string): string =>
  [
    `diff --git a/${file} b/${file}`,
    'deleted file mode 100644',
    `--- a/${file}`,
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-gone',
    '',
  ].join('\n');

/** An LCOV record of `file` with the hits of each line, and the branch lines `branches` holds. */
const record = (file: string, hits: Record<number, number>, branches = ''): string =>
  [
    `SF:${file}`,
    ...Object.entries(hits).map(([line, hit]) => `DA:${line},${hit}`),
    branches,
    'end_of_record',
  ].join('\n');
/** The LCOV report `text` as the reader gives it, its paths relative to the worktree. */
const lcov = (text: string): ReadCoverage => parseLcov(text, worktree);

const skippedAt = (line: number): string => `<testsuites>
  <testcase name="clamps above" file="test/calc.test.ts" line="3"/>
  <testcase name="clamps below" file="test/calc.test.ts" line="${line}"><skipped/></testcase>
</testsuites>`;
const junitFile = join(worktree, 'junit.xml');
const skipReason = (line: number): string =>
  `test "clamps below" is skipped at test/calc.test.ts:${line}, a line the batch added: a change may not skip a test it was proven by`;

const check = async ({
  end = passedWith(testReading()),
  before = read(mapOf(calc)),
  after = mapOf(calc),
  diff = '' as string | GitResult,
  /** The files at the base, or git's last line of stderr when they cannot be listed. */
  atBase = [] as string[] | string,
  /** The coverage each path reads, by path: a path that holds none is no report. */
  coverage = {} as Record<string, ReadCoverage>,
  /** The coverage a path reads in a root, when it depends on the root. */
  coverageIn = undefined as
    | ((
        format: CoverageFormat,
        path: string,
        root: string,
        folders?: readonly string[],
      ) => ReadCoverage)
    | undefined,
  /** The text of each changed file at the tip, by path: a path that holds none reads as no file. */
  sources = {} as Record<string, string>,
  /** Why a pattern is refused, by pattern. */
  refused = {} as Record<string, string>,
  /** What each test report file reads, by file: none is there unless the test says so. */
  testReports = {} as Record<string, BoundedRead>,
  folders = [] as string[],
  platform = 'linux' as NodeJS.Platform,
  realPath = undefined as ((path: string) => string) | undefined,
  /** The tree an earlier green passed, when this run's tests were chosen from it. */
  since = undefined as string | undefined,
  /** The change since that tree by file, which git narrows to the files a call names. */
  sinceParts = {} as Record<string, string>,
  /** The step's cancel. */
  signal = new AbortController().signal as AbortSignal,
} = {}) => {
  const asked: string[] = [];
  const { git, calls, options } = fakeGit((_cwd, args) => {
    if (args.includes('diff')) {
      // `git diff <from> <to> -- <pathspecs>`
      const stop = args.indexOf('--');
      asked.push(`diff ${args[stop - 2]}..${args[stop - 1]}`);
      if (args[stop - 2] === since) return ok(narrowedDiff(args, sinceParts));
      return typeof diff === 'string' ? ok(diff) : diff;
    }
    if (args[0] === 'ls-tree') {
      asked.push(`files at ${args.at(-2)}`);
      return typeof atBase === 'string'
        ? { code: 128, stdout: '', stderr: `fatal: ${atBase}\n` }
        : ok(atBase.map((path) => `${path}\0`).join(''));
    }
    return { code: 1, stdout: '', stderr: `unexpected git ${args.join(' ')}` };
  });
  const reports: ReportFiles = {
    clear: () =>
      assert.fail('the uncovered-line check clears nothing: the test check ran before it'),
    read: (file) => {
      asked.push(`read ${file}`);
      return testReports[file] ?? { kind: 'missing' };
    },
  };
  const find = (pattern: string) => {
    const why = refused[pattern];
    return why === undefined
      ? { paths: [join(worktree, ...pattern.split('/'))] }
      : { refused: why };
  };
  const isFolder = (path: string): boolean => folders.includes(path);
  const uncovered = createUncoveredCheck({
    git: cappedGit(git),
    clone: () => clone,
    platform,
    testReportsOf: moduleReports({ reports, find, isFolder }),
    testMap: {
      at: async () => ({ kind: 'none' }),
      reports: find,
      coverage: (format, path, root, folders) => {
        asked.push(`coverage ${format} ${path}`);
        if (coverageIn !== undefined) return coverageIn(format, path, root, folders);
        return coverage[path] ?? { readable: false, reason: `no report at ${path}` };
      },
      ...(realPath === undefined ? {} : { realPath }),
      source: (path) => {
        asked.push(`source ${path}`);
        return sources[path];
      },
      isFolder,
    },
  });
  const maps = { base, before, after };
  const ended = await uncovered(end, where, maps, signal, since);
  return { end: ended, asked, calls, options };
};

/** The reason of a failed ending, or a failure of the test. */
const reasonOf = (end: AttemptEnd): string =>
  end.ending.kind === 'failed' ? end.ending.reason : assert.fail(JSON.stringify(end.ending));
const blockedOn = (summary: string) => ({
  kind: 'blocked',
  blockerKind: 'environment',
  summary,
});

describe('createUncoveredCheck: the change read from the base to the branch (ADR 0274, ADR 0452)', () => {
  it("reads the change in the clone from the batch's base to the attempt's branch, not the commit it started at", async () => {
    const { asked, calls } = await check({
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    assert.deepEqual(
      asked.filter((line) => line.startsWith('diff ')),
      [`diff ${base}..${head}`],
    );
    assert.ok(calls.every(([cwd]) => cwd === clone));
  });

  it('is blocked on the environment, keeping the readings, when git cannot read the change', async () => {
    const { end } = await check({
      diff: { code: 128, stdout: '', stderr: 'warning: x\nfatal: bad object\n' },
    });
    assert.deepEqual(
      end.ending,
      blockedOn('the change of the batch cannot be read: fatal: bad object'),
    );
    assert.deepEqual(end.readings, [testReading()]);
  });

  it('reads no base file unless the batch deleted one, and drops a base module whose every file it deleted', async () => {
    const legacy: TestMapModule = {
      ...calc,
      name: 'legacy',
      code: ['legacy/**'],
      tests: { paths: ['legacy-test/**'] },
      coverage: { format: 'lcov', path: 'legacy/lcov.info' },
    };
    const both = mapOf(calc, legacy);
    const kept = await check({
      before: read(both),
      after: both,
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    assert.ok(!kept.asked.some((line) => line.startsWith('files at')), kept.asked.join('\n'));
    // Nothing was deleted, so the legacy module stays and its report is asked for.
    assert.ok(kept.asked.includes('coverage lcov legacy/lcov.info'), kept.asked.join('\n'));
    const dropped = await check({
      before: read(both),
      after: both,
      diff: adding('src/calc.ts', 1, 1) + deleting('legacy/old.ts'),
      atBase: ['src/calc.ts', 'legacy/old.ts'],
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    assert.deepEqual(dropped.end.ending, { kind: 'succeeded', output: null });
    assert.ok(dropped.asked.includes(`files at ${base}`), dropped.asked.join('\n'));
    assert.ok(!dropped.asked.includes('coverage lcov legacy/lcov.info'), dropped.asked.join('\n'));
  });

  it("is blocked on the environment when the base's files cannot be listed", async () => {
    const { end } = await check({ diff: deleting('src/old.ts'), atBase: 'not a tree' });
    assert.deepEqual(
      end.ending,
      blockedOn(`the files of ${base} cannot be read: fatal: not a tree`),
    );
  });

  it('reads the map the batch added when the base has none', async () => {
    const { end } = await check({
      before: { kind: 'none' },
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 0 })) },
    });
    assert.equal(reasonOf(end), '1 changed line no test runs, all in src/calc.ts: line 1');
  });
});

describe('createUncoveredCheck: the change since an earlier green, after main gained large files', () => {
  /** The tree the earlier green passed. */
  const since = 'b'.repeat(40);
  const narrowed = passedWith(testReading(true));

  it('judges the line the batch added since, and fails when no test ran it', async () => {
    const { end } = await check({
      end: narrowed,
      since,
      // The batch added lines 1 and 2, of which the earlier green passed line 1.
      diff: adding('src/calc.ts', 1, 2),
      sinceParts: { ...largeBinaries(), 'src/calc.ts': adding('src/calc.ts', 2, 1) },
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 0, 2: 0 })) },
    });
    assert.equal(reasonOf(end), '1 changed line no test runs, all in src/calc.ts: line 2');
  });

  it('reads nothing since the earlier green when the batch changed no file', async () => {
    const { end, asked } = await check({
      end: narrowed,
      since,
      diff: '',
      sinceParts: largeBinaries(),
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(
      asked.filter((line) => line.startsWith('diff ')),
      [`diff ${base}..${head}`],
    );
  });

  it("gives the read since the earlier green the step's cancel", async () => {
    const cancel = new AbortController();
    const { calls, options } = await check({
      end: narrowed,
      since,
      signal: cancel.signal,
      diff: adding('src/calc.ts', 1, 1),
      sinceParts: { 'src/calc.ts': adding('src/calc.ts', 1, 1) },
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    const read = calls.findIndex((call) => call.includes(since));
    cancel.abort();
    assert.equal(options[read]?.signal?.aborted, true);
  });

  it("is still blocked when the batch's own file changed by more than 16 MiB since", async () => {
    const { end } = await check({
      end: narrowed,
      since,
      diff: adding('src/calc.ts', 1, 1),
      sinceParts: { 'src/calc.ts': Object.values(largeBinaries()).join('') },
    });
    assert.deepEqual(
      end.ending,
      blockedOn(
        'the change since the tree an earlier green passed cannot be read: git wrote more than 16 MiB of output',
      ),
    );
  });
});

describe('createUncoveredCheck: the changed lines no test ran (ADR 0274)', () => {
  it('passes a step whose changed lines a test ran, returning its end as it was', async () => {
    const ended = passedWith(testReading());
    const { end } = await check({
      end: ended,
      diff: adding('src/calc.ts', 1, 2),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1, 2: 4 })) },
    });
    assert.deepEqual(end, ended);
  });

  it('fails a step on the lines no test ran, along its onFail route and keeping its readings', async () => {
    const { end } = await check({
      diff: adding('src/calc.ts', 12, 3),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 12: 0, 13: 0, 14: 0 })) },
    });
    assert.equal(end.ending.kind === 'failed' && end.ending.retryable, false);
    assert.equal(reasonOf(end), '3 changed lines no test runs, all in src/calc.ts: lines 12–14');
    assert.deepEqual(end.readings, [testReading()]);
  });

  it('fails a changed line whose branch data shows an untaken branch', async () => {
    const { end } = await check({
      diff: adding('src/clamp.ts', 7, 1),
      coverage: {
        'lcov.info': lcov(record('src/clamp.ts', { 7: 2 }, 'BRDA:7,0,0,2\nBRDA:7,0,1,0')),
      },
    });
    assert.equal(
      reasonOf(end),
      '1 changed line no test runs, all in src/clamp.ts: line 7 (branch not taken)',
    );
  });

  it("passes a changed line that a test runs, in the union of two modules' reports", async () => {
    const { end, asked } = await check({
      before: read(mapOf(calc, web)),
      after: mapOf(calc, web),
      diff: adding('src/shared.ts', 3, 2),
      coverage: {
        // calc's tests run line 3, web's line 4, and neither both.
        'lcov.info': lcov(record('src/shared.ts', { 3: 1, 4: 0 })),
        'web/lcov.info': lcov(record('src/shared.ts', { 3: 0, 4: 5 })),
      },
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.ok(asked.includes('coverage lcov lcov.info'), asked.join('\n'));
    assert.ok(asked.includes('coverage lcov web/lcov.info'), asked.join('\n'));
  });

  it('names each file once, in the order of the change, with its own lines', async () => {
    const { end } = await check({
      diff: adding('src/a.ts', 1, 2) + adding('src/b.ts', 4, 1),
      coverage: {
        'lcov.info': lcov(
          [record('src/a.ts', { 1: 0, 2: 0 }), record('src/b.ts', { 4: 0 })].join('\n'),
        ),
      },
    });
    assert.equal(
      reasonOf(end),
      '3 changed lines no test runs: src/a.ts: lines 1–2; src/b.ts: line 4',
    );
  });

  it('finds a changed file in a report that names it in another case only where the file system folds case', async () => {
    const coverage = { 'lcov.info': lcov(record('src/calc.ts', { 2: 0 })) };
    const folded = await check({ platform: 'win32', diff: adding('src/Calc.ts', 2, 1), coverage });
    assert.equal(reasonOf(folded.end), '1 changed line no test runs, all in src/Calc.ts: line 2');
    const exact = await check({ platform: 'linux', diff: adding('src/Calc.ts', 2, 1), coverage });
    assert.deepEqual(exact.end.coverage, { notLoaded: { files: ['src/Calc.ts'], more: 0 } });
  });

  it('reads a report that names the worktree by its real path, as the check sandbox runs it', async () => {
    const real = (path: string): string => `/private${path.replaceAll('\\', '/')}`;
    const { end, asked } = await check({
      realPath: real,
      diff: adding('src/calc.ts', 1, 1),
      // The report names its files by the real path of the worktree, as a run started there does.
      coverageIn: (_format, _path, root) =>
        parseLcov(`SF:${real(worktree)}/src/calc.ts\nDA:1,0\nend_of_record\n`, root),
    });
    assert.equal(reasonOf(end), '1 changed line no test runs, all in src/calc.ts: line 1');
    // The report is read once in each root, the worktree's own and its real path.
    assert.equal(asked.filter((line) => line === 'coverage lcov lcov.info').length, 2);
  });

  it("gives the reader the folders of the report's own module, where its tests may have run (#2413)", async () => {
    const both = mapOf(calc, web);
    const folders = new Map<string, readonly string[] | undefined>();
    await check({
      before: read(both),
      after: both,
      diff: adding('src/calc.ts', 1, 1) + adding('web/add.ts', 1, 1),
      coverageIn: (_format, path, _root, given) => {
        folders.set(path, given);
        return lcov(record('src/calc.ts', { 1: 1 }));
      },
    });
    assert.deepEqual(
      [...folders].map(([path, given]) => [path, given?.toSorted()]),
      [
        ['lcov.info', ['src', 'test']],
        ['web/lcov.info', ['web', 'web-test']],
      ],
    );
  });

  it('reads no coverage for a change only to a test area, and returns the end as it was', async () => {
    const ended = passedWith(testReading());
    const { end, asked } = await check({ end: ended, diff: adding('test/calc.test.ts', 1, 3) });
    assert.deepEqual(end, ended);
    assert.ok(!asked.some((line) => line.startsWith('coverage')), asked.join('\n'));
  });
});

describe('createUncoveredCheck: the branch V8 adds after a try that never completes (ADR 1696)', () => {
  // `hint` of after-finally.test.ts: the try returns, the catch returns or rethrows, and node's LCOV
  // puts one untaken branch on the finally line, 8.
  const hint = [
    'export const hint = (open: () => { read: () => string; close: () => void }): string | undefined => {',
    '  const store = open();',
    '  try {',
    '    return store.read();',
    '  } catch (error) {',
    '    if (error instanceof RangeError) return undefined;',
    '    throw error;',
    '  } finally {',
    '    store.close();',
    '  }',
    '};',
  ].join('\n');
  const hits = { 1: 1, 2: 3, 3: 3, 4: 3, 5: 3, 6: 2, 7: 1, 8: 3, 9: 3, 10: 3, 11: 1 };
  const unreachable = 'BRDA:1,0,0,1\nBRDA:1,1,0,3\nBRDA:5,2,0,2\nBRDA:6,3,0,1\nBRDA:8,4,0,0';

  it('passes a changed finally line whose only untaken branch is the unreachable one, reading the file as the tip has it', async () => {
    const { end, asked } = await check({
      diff: adding('src/calc.ts', 1, 11),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', hits, unreachable)) },
      sources: { 'src/calc.ts': hint },
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.ok(asked.includes('source src/calc.ts'), asked.join('\n'));
  });

  it('still fails a changed finally line whose catch falls through (regression)', async () => {
    const falls = hint.replace('    throw error;', '    store.close();');
    const { end } = await check({
      diff: adding('src/calc.ts', 8, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', hits, unreachable)) },
      sources: { 'src/calc.ts': falls },
    });
    assert.equal(
      reasonOf(end),
      '1 changed line no test runs, all in src/calc.ts: line 8 (branch not taken)',
    );
  });

  it('still fails an ordinary if with an untaken arm in a file that holds such a finally (regression)', async () => {
    const { end } = await check({
      diff: adding('src/calc.ts', 6, 1),
      coverage: {
        'lcov.info': lcov(record('src/calc.ts', hits, `${unreachable}\nBRDA:6,9,0,0`)),
      },
      sources: { 'src/calc.ts': hint },
    });
    assert.equal(
      reasonOf(end),
      '1 changed line no test runs, all in src/calc.ts: line 6 (branch not taken)',
    );
  });
});

describe('createUncoveredCheck: what the check did not measure, for the status comment (ADR 0274, ADR 0288)', () => {
  it('lists a changed code file no LCOV report holds as not loaded by any test, without failing', async () => {
    const { end } = await check({
      diff: adding('src/types.ts', 1, 3),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(end.coverage, { notLoaded: { files: ['src/types.ts'], more: 0 } });
  });

  it('lists a changed code file no Cobertura report holds as having no executable lines', async () => {
    const dotnet: TestMapModule = { ...calc, coverage: { format: 'cobertura', path: 'cobertura' } };
    const { end } = await check({
      before: read(mapOf(dotnet)),
      after: mapOf(dotnet),
      diff: adding('src/IShape.cs', 4, 2),
      coverage: { cobertura: lcov(record('src/Calc.cs', { 1: 1 })) },
    });
    assert.deepEqual(end.coverage, { noLines: { files: ['src/IShape.cs'], more: 0 } });
  });

  it('lists a changed file outside every code area, and a module with coverage none the change touched', async () => {
    const legacy: TestMapModule = { ...calc, name: 'legacy', code: ['cfml/**'], coverage: 'none' };
    const { end, asked } = await check({
      before: read(mapOf(calc, legacy)),
      after: mapOf(calc, legacy),
      diff: adding('cfml/index.cfm', 1, 4) + adding('fixtures/rates.json', 1, 2),
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.deepEqual(end.coverage, {
      outside: { files: ['fixtures/rates.json'], more: 0 },
      unmeasured: ['legacy'],
    });
    // A module with no coverage tool has no report to read.
    assert.ok(!asked.some((line) => line.startsWith('coverage')), asked.join('\n'));
  });

  it('lists ten files and counts the rest, cutting a long name and naming a name of blanks', async () => {
    const files = Array.from({ length: 12 }, (_, index) => `src/t${index + 10}.ts`);
    const long = `fixtures/${'a'.repeat(1200)}.json`;
    const { end } = await check({
      diff: files.map((file) => adding(file, 1, 1)).join(''),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    assert.deepEqual(end.coverage, { notLoaded: { files: files.slice(0, 10), more: 2 } });
    const odd = await check({
      diff: adding(long, 1, 1) + adding('   ', 1, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    assert.deepEqual(odd.end.coverage?.outside?.files, [long.slice(0, 1000), '(a name of blanks)']);
  });

  it('keeps the listing on a failed step', async () => {
    const { end } = await check({
      diff: adding('src/calc.ts', 1, 1) + adding('fixtures/rates.json', 1, 2),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 0 })) },
    });
    assert.equal(reasonOf(end), '1 changed line no test runs, all in src/calc.ts: line 1');
    assert.deepEqual(end.coverage, { outside: { files: ['fixtures/rates.json'], more: 0 } });
  });
});

describe("createUncoveredCheck: a module's coverage report that cannot be read (ADR 0274, ADR 0242)", () => {
  const two = { before: read(mapOf(calc, web)), after: mapOf(calc, web) };

  it("fails the step along its onFail route when a touched module's report cannot be read", async () => {
    const { end } = await check({ diff: adding('src/calc.ts', 1, 1) });
    assert.equal(
      reasonOf(end),
      'the coverage report of module "calc" cannot be read: no report at lcov.info',
    );
    assert.deepEqual(end.readings, [testReading()]);
  });

  it("blocks the step on its environment when an untouched module's report cannot be read", async () => {
    const { end } = await check({
      ...two,
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    assert.deepEqual(
      end.ending,
      blockedOn(
        'the coverage report of module "web" at web/lcov.info cannot be read, though the change touches none of its code: no report at web/lcov.info',
      ),
    );
  });

  it('blocks the step on its environment when a report is past what is read', async () => {
    const reason = 'lcov.info: it is larger than 16777216 bytes';
    const { end } = await check({
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': { readable: false, reason, environment: true } },
    });
    assert.deepEqual(
      end.ending,
      blockedOn(`the coverage report of module "calc" cannot be read: ${reason}`),
    );
  });

  it("blocks the step on its environment when a module's report path is refused", async () => {
    const why = 'lcov.info leads out of the worktree';
    const { end } = await check({
      diff: adding('src/calc.ts', 1, 1),
      refused: { 'lcov.info': why },
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    assert.deepEqual(
      end.ending,
      blockedOn(`the coverage report of module "calc" cannot be looked for: ${why}`),
    );
  });

  it('reads no report of an untouched module after a run of testChanged, which may not run its tests', async () => {
    const { end, asked } = await check({
      ...two,
      end: passedWith(testReading(true)),
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.ok(!asked.includes('coverage lcov web/lcov.info'), asked.join('\n'));
  });

  it('still fails a changed line no test ran in a module the change touches after a run of testChanged', async () => {
    const { end } = await check({
      ...two,
      end: passedWith(testReading(true)),
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 0 })) },
    });
    assert.equal(reasonOf(end), '1 changed line no test runs, all in src/calc.ts: line 1');
  });

  it('fails a new code file no test reaches, with the empty LCOV of a run of testChanged that ran no test', async () => {
    const { end } = await check({
      end: passedWith(testReading(true)),
      diff: adding('src/calc.ts', 1, 3),
      coverage: { 'lcov.info': lcov('') },
    });
    assert.equal(reasonOf(end), '3 changed lines no test runs, all in src/calc.ts: lines 1–3');
  });
});

describe('createUncoveredCheck: the kinds of tests the change added files of (ADR 0430)', () => {
  const slow = {
    kind: 'slow',
    paths: ['it/**'],
    coverage: { format: 'lcov' as const, path: 'it/lcov.info' },
  };
  const kinded: TestMapModule = { ...calc, kinds: [slow] };
  const map = { before: read(mapOf(kinded)), after: mapOf(kinded) };
  const change = adding('src/calc.ts', 1, 1) + adding('it/a.test.ts', 1, 2);

  it("reads the kind's report beside the modules', so a line either run reached is tested", async () => {
    const { end, asked } = await check({
      ...map,
      diff: change,
      coverage: {
        'lcov.info': lcov(record('src/calc.ts', { 1: 0 })),
        'it/lcov.info': lcov(record('src/calc.ts', { 1: 3 })),
      },
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.ok(asked.includes('coverage lcov it/lcov.info'), asked.join('\n'));
  });

  it("gives the reader the folders of the modules that list the report's kind (#2413)", async () => {
    const both = mapOf(kinded, web);
    const folders = new Map<string, readonly string[] | undefined>();
    await check({
      before: read(both),
      after: both,
      diff: change,
      coverageIn: (_format, path, _root, given) => {
        folders.set(path, given);
        return lcov(record('src/calc.ts', { 1: 1 }));
      },
    });
    assert.deepEqual(folders.get('it/lcov.info')?.toSorted(), ['src', 'test']);
  });

  it("reads no kind's report when the change added none of its test files", async () => {
    const { asked } = await check({
      ...map,
      diff: adding('src/calc.ts', 1, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    assert.ok(!asked.includes('coverage lcov it/lcov.info'), asked.join('\n'));
  });

  it("fails the step when the kind's report cannot be read, and blocks it when it is past what is read", async () => {
    const coverage = { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) };
    const failed = await check({ ...map, diff: change, coverage });
    assert.equal(
      reasonOf(failed.end),
      'the coverage report of test kind "slow" cannot be read: no report at it/lcov.info',
    );
    const reason = 'it/lcov.info: it is larger than 16777216 bytes';
    const large = await check({
      ...map,
      diff: change,
      coverage: { ...coverage, 'it/lcov.info': { readable: false, reason, environment: true } },
    });
    assert.deepEqual(
      large.end.ending,
      blockedOn(`the coverage report of test kind "slow" cannot be read: ${reason}`),
    );
  });

  it("blocks the step on its environment when the kind's report path is refused", async () => {
    const why = 'it/lcov.info leads out of the worktree';
    const { end } = await check({
      ...map,
      diff: change,
      refused: { 'it/lcov.info': why },
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 1: 1 })) },
    });
    assert.deepEqual(
      end.ending,
      blockedOn(`the coverage report of test kind "slow" cannot be looked for: ${why}`),
    );
  });
});

describe('createUncoveredCheck: a skip the batch added fails the step (ADR 0274, #727)', () => {
  const maps = { before: read(mapOf(junit)), after: mapOf(junit) };
  const tests = adding('test/calc.test.ts', 5, 2);

  it('fails a step whose report places a skip in a line the batch added, retryably never', async () => {
    const { end } = await check({
      ...maps,
      diff: tests,
      testReports: { [junitFile]: { kind: 'text', text: skippedAt(6) } },
    });
    assert.equal(end.ending.kind === 'failed' && end.ending.retryable, false);
    assert.equal(reasonOf(end), skipReason(6));
  });

  it('passes a skip on a line the base had, and reads the report of the module whose tests the change touched', async () => {
    const { end, asked } = await check({
      ...maps,
      diff: tests,
      testReports: { [junitFile]: { kind: 'text', text: skippedAt(2) } },
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.ok(asked.includes(`read ${junitFile}`), asked.join('\n'));
  });

  it('names the skip before a changed line no test runs', async () => {
    const { end } = await check({
      ...maps,
      diff: tests + adding('src/calc.ts', 12, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 12: 0 })) },
      testReports: { [junitFile]: { kind: 'text', text: skippedAt(5) } },
    });
    assert.equal(reasonOf(end), skipReason(5));
  });

  it("places a skip the run names by the worktree's real path", async () => {
    const real = join('/private', 'work', 'real');
    const skip = `<testsuites>
  <testcase name="clamps below" file="${join(real, 'test', 'calc.test.ts')}" line="5"><skipped/></testcase>
</testsuites>`;
    const { end } = await check({
      ...maps,
      diff: tests,
      testReports: { [junitFile]: { kind: 'text', text: skip } },
      realPath: () => real,
    });
    assert.equal(reasonOf(end), skipReason(5));
  });

  it("places a report's relative skip only in a test file of its own module", async () => {
    const other: TestMapModule = {
      ...junit,
      name: 'other',
      code: ['other/**'],
      tests: { paths: ['other-test/**'] },
      testReport: { format: 'junit', path: 'other.xml' },
      coverage: 'none',
    };
    // calc's report names a relative calc.test.ts, which only the other module's added file ends with.
    const skip = `<testsuites>
  <testcase name="later" file="calc.test.ts" line="5"><skipped/></testcase>
</testsuites>`;
    const { end } = await check({
      before: read(mapOf(junit, other)),
      after: mapOf(junit, other),
      diff: adding('other-test/calc.test.ts', 5, 2),
      testReports: { [junitFile]: { kind: 'text', text: skip } },
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('judges only a separate test file: a skip in a code file the batch added a line to passes', async () => {
    const inCode = `<testsuites>
  <testcase name="clamps inline" file="src/calc.ts" line="12"><skipped/></testcase>
</testsuites>`;
    const { end } = await check({
      ...maps,
      diff: adding('src/calc.ts', 12, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 12: 1 })) },
      testReports: { [junitFile]: { kind: 'text', text: inCode } },
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('reads no test report of a module whose tests the change touched none of, or when it added no test line', async () => {
    const other: TestMapModule = {
      ...junit,
      name: 'other',
      code: ['other/**'],
      tests: { paths: ['other-test/**'] },
      testReport: { format: 'junit', path: 'other.xml' },
      coverage: 'none',
    };
    const otherFile = join(worktree, 'other.xml');
    const touched = await check({
      before: read(mapOf(junit, other)),
      after: mapOf(junit, other),
      diff: tests,
      testReports: { [otherFile]: { kind: 'unread', reason: 'it is past 16 MiB' } },
    });
    assert.deepEqual(touched.end.ending, { kind: 'succeeded', output: null });
    assert.ok(!touched.asked.includes(`read ${otherFile}`), touched.asked.join('\n'));
    const code = await check({
      ...maps,
      diff: adding('src/calc.ts', 12, 1),
      coverage: { 'lcov.info': lcov(record('src/calc.ts', { 12: 1 })) },
      testReports: { [junitFile]: { kind: 'text', text: 'not JUnit' } },
    });
    assert.deepEqual(code.end.ending, { kind: 'succeeded', output: null });
    assert.ok(!code.asked.some((line) => line.startsWith('read ')), code.asked.join('\n'));
  });

  it('reads no TRX test report, which no reader reads', async () => {
    const trx: TestMapModule = { ...calc, testReport: { format: 'trx', path: 'results.trx' } };
    const trxFile = join(worktree, 'results.trx');
    const { end, asked } = await check({
      before: read(mapOf(trx)),
      after: mapOf(trx),
      diff: tests,
      testReports: { [trxFile]: { kind: 'text', text: '<TestRun/>' } },
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
    assert.ok(!asked.includes(`read ${trxFile}`), asked.join('\n'));
  });

  it('blocks the step on its environment when a test report path is refused or names a folder', async () => {
    const why = 'junit.xml leads out of the worktree';
    const refused = await check({ ...maps, diff: tests, refused: { 'junit.xml': why } });
    assert.deepEqual(
      refused.end.ending,
      blockedOn(`the test report of module "calc" cannot be looked for: ${why}`),
    );
    const folder = await check({ ...maps, diff: tests, folders: [junitFile] });
    assert.equal(folder.end.ending.kind, 'blocked');
    assert.match(
      folder.end.ending.kind === 'blocked' ? folder.end.ending.summary : '',
      /^the test report pattern junit\.xml of module "calc" names a folder, junit\.xml:/,
    );
  });

  it('fails the step along its onFail route when a test report cannot be read or is not JUnit XML', async () => {
    const unread = await check({
      ...maps,
      diff: tests,
      testReports: { [junitFile]: { kind: 'unread', reason: 'it is past 16 MiB' } },
    });
    assert.equal(
      reasonOf(unread.end),
      'the test report junit.xml of module "calc" cannot be read: it is past 16 MiB',
    );
    const garbled = await check({
      ...maps,
      diff: tests,
      testReports: { [junitFile]: { kind: 'text', text: 'TAP version 13' } },
    });
    assert.match(
      reasonOf(garbled.end),
      /^the test report junit\.xml of module "calc" is not JUnit XML: /,
    );
  });
});
