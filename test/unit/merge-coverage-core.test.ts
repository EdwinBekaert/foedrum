// The coverage of npm run check's test runs, merged and held to npm test's thresholds (#1715). The
// merge gets the arguments checkSteps gives its step, and reads and writes through fakes. The LCOV
// is written as node's lcov reporter writes it: a branch's block number and an anonymous
// function's name are their positions in that run's list for the file.

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { Worker } from 'node:worker_threads';
import type { Affected } from '../../scripts/affected-tests/core.ts';
import { checkSteps, type TestRun } from '../../scripts/check.ts';
import { mergeCoverage } from '../../scripts/merge-coverage/core.ts';
import { type TestEvent, withoutMergedCoverage } from '../../scripts/test-budget-reporter.ts';
import type { CoverageReport } from '../../src/formats/coverage-report.ts';
import { parseLcov } from '../../src/formats/lcov.ts';
import { isMerge, isShard, isTestRun, lcovReportOf } from '../helpers/check-steps.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const npmCli = '/usr/local/lib/node_modules/npm/bin/npm-cli.js';
const ROOT = resolve('/work/tree');

interface FileCoverage {
  // Line number to hits.
  lines: Record<number, number>;
  // [line, times taken]
  branches?: [number, number][];
  // [line, name (undefined for an anonymous one), times called]
  functions?: [number, string | undefined, number][];
}

const record = (file: string, { lines, branches = [], functions = [] }: FileCoverage): string => {
  const named = functions.map(
    ([line, name, count], at) => [line, name ?? `anonymous_${at}`, count] as const,
  );
  const hits = Object.entries(lines);
  return [
    'TN:',
    `SF:${join(...file.split('/'))}`,
    ...named.map(([line, name]) => `FN:${line},${name}`),
    ...named.map(([, name, count]) => `FNDA:${count},${name}`),
    `FNF:${named.length}`,
    `FNH:${named.filter(([, , count]) => count > 0).length}`,
    ...branches.map(([line, count], at) => `BRDA:${line},${at},0,${count}`),
    `BRF:${branches.length}`,
    `BRH:${branches.filter(([, count]) => count > 0).length}`,
    ...hits.map(([line, count]) => `DA:${line},${count}`),
    `LH:${hits.filter(([, count]) => count > 0).length}`,
    `LF:${hits.length}`,
    'end_of_record',
    '',
  ].join('\n');
};

// `total` lines from 1, those from `from` to `to` run.
const linesRun = (total: number, from: number, to: number): Record<number, number> =>
  Object.fromEntries(
    Array.from({ length: total }, (_, at) => [at + 1, at + 1 >= from && at + 1 <= to ? 1 : 0]),
  );

// `total` branches, or functions, of which the first `taken` ran.
const branchesRun = (total: number, taken: number): [number, number][] =>
  Array.from({ length: total }, (_, at) => [at + 1, at < taken ? 1 : 0]);
const functionsRun = (total: number, called: number): [number, string, number][] =>
  Array.from({ length: total }, (_, at) => [at + 1, `f${at}`, at < called ? 1 : 0]);

const local = (path: string): string => relative(ROOT, resolve(ROOT, path)).split(sep).join('/');

interface Setup {
  tests?: TestRun | Affected;
  lcov?: boolean;
  // The report of one test run that was never written.
  missing?: number;
}

// Runs the merge step of a check on the reports given to its test runs, the shards first and the
// property and chaos run last; a run without one wrote an empty report, as a run that loaded
// nothing does.
const merge = async (
  reports: string[],
  { tests = { kind: 'coverage' }, lcov = false, missing }: Setup = {},
) => {
  const steps = checkSteps(npmCli, tests, lcov);
  const step = steps.find(isMerge);
  assert.ok(step, 'the check has no step that merges the coverage');
  const runs = steps.filter(isTestRun);
  const paths = [...runs.filter(isShard), ...runs.filter((run) => !isShard(run))].map(
    ({ args }) => lcovReportOf(args) ?? '',
  );
  assert.ok(paths.length >= reports.length, 'more reports than test runs');
  const files = new Map(paths.map((path, at) => [local(path), reports[at] ?? '']));
  if (missing !== undefined) files.delete(local(paths[missing] ?? ''));
  const read: string[] = [];
  const saved = new Map<string, string>();
  let written = '';
  const exitCode = await mergeCoverage({
    argv: step.args.slice(1),
    root: ROOT,
    read: async (path) => {
      read.push(local(path));
      const text = files.get(local(path));
      if (text === undefined) {
        throw Object.assign(new Error(`ENOENT: no such file, open '${path}'`), { code: 'ENOENT' });
      }
      return text;
    },
    save: async (path, text) => {
      saved.set(local(path), text);
    },
    write: (text) => {
      written += text;
    },
  });
  return { exitCode, written, read, saved, paths: paths.map(local) };
};

describe("the merged coverage of CI's full run", () => {
  it('reads the report of every test run', async () => {
    const report = record('src/a.ts', { lines: linesRun(10, 1, 10) });
    const { exitCode, read, paths } = await merge([report]);
    assert.equal(exitCode, 0);
    assert.deepEqual([...new Set(read)].sort(), [...paths].sort());
  });

  it('counts a line one shard ran as run, though no shard alone meets the threshold', async () => {
    const { exitCode, written } = await merge([
      record('src/a.ts', { lines: linesRun(100, 1, 45) }),
      record('src/a.ts', { lines: linesRun(100, 46, 90) }),
    ]);
    assert.equal(exitCode, 0, written);
  });

  it('counts the lines only the property and chaos run ran', async () => {
    const unit = record('src/a.ts', { lines: linesRun(100, 1, 20) });
    const { exitCode, written } = await merge([
      unit,
      unit,
      unit,
      unit,
      record('src/a.ts', { lines: linesRun(100, 21, 90) }),
    ]);
    assert.equal(exitCode, 0, written);
  });

  // The runs overlap, so adding up what each ran would pass.
  it('fails when the merged lines are below 90 percent', async () => {
    const { exitCode, written } = await merge([
      record('src/a.ts', { lines: linesRun(100, 1, 60) }),
      record('src/a.ts', { lines: linesRun(100, 30, 89) }),
    ]);
    assert.equal(exitCode, 1);
    assert.match(written, /line coverage does not meet threshold of 90%/);
  });

  it('takes the threshold over all files together, not file by file', async () => {
    const { exitCode, written } = await merge([
      record('src/a.ts', { lines: linesRun(100, 1, 100) }),
      record('src/b.ts', { lines: linesRun(5, 0, 0) }),
    ]);
    assert.equal(exitCode, 0, written);
  });

  it('passes at 85 percent of branches', async () => {
    const lines = linesRun(20, 1, 20);
    const { exitCode, written } = await merge([
      record('src/a.ts', { lines, branches: branchesRun(20, 17) }),
    ]);
    assert.equal(exitCode, 0, written);
  });

  it('fails below 85 percent of branches', async () => {
    const lines = linesRun(25, 1, 25);
    const { exitCode, written } = await merge([
      record('src/a.ts', { lines, branches: branchesRun(25, 21) }),
    ]);
    assert.equal(exitCode, 1);
    assert.match(written, /branch coverage does not meet threshold of 85%/);
  });

  // The merge of two runs of one module of 20 branches, one on each line, each run taking those
  // of its range.
  const mergeTaking = (...ranges: [number, number][]) =>
    merge(
      ranges.map(([from, to]) =>
        record('src/a.ts', {
          lines: linesRun(20, 1, 20),
          branches: Array.from({ length: 20 }, (_, at) => [
            at + 1,
            at + 1 >= from && at + 1 <= to ? 1 : 0,
          ]),
        }),
      ),
    );

  it('takes the branch threshold on the branches any run took, not report by report', async () => {
    const { exitCode, written } = await mergeTaking([1, 12], [8, 17]);
    assert.equal(exitCode, 0, written);
  });

  it('counts a branch two runs took once toward the branch threshold', async () => {
    const { exitCode, written } = await mergeTaking([1, 12], [5, 16]);
    assert.equal(exitCode, 1, written);
    assert.match(written, /80\.00% branch coverage does not meet threshold of 85%/);
  });

  it('passes at 90 percent of functions', async () => {
    const lines = linesRun(10, 1, 10);
    const { exitCode, written } = await merge([
      record('src/a.ts', { lines, functions: functionsRun(10, 9) }),
    ]);
    assert.equal(exitCode, 0, written);
  });

  it('fails below 90 percent of functions', async () => {
    const lines = linesRun(9, 1, 9);
    const { exitCode, written } = await merge([
      record('src/a.ts', { lines, functions: functionsRun(9, 8) }),
    ]);
    assert.equal(exitCode, 1);
    assert.match(written, /function coverage does not meet threshold of 90%/);
  });

  it('keeps functions of one name on different lines apart when each shard lists one', async () => {
    const lines = linesRun(10, 1, 10);
    const { exitCode, written } = await merge([
      record('src/a.ts', { lines, functions: [[5, 'run', 1]] }),
      record('src/a.ts', { lines, functions: [[9, 'run', 0]] }),
    ]);
    assert.equal(exitCode, 1, written);
    assert.match(written, /50\.00% function coverage does not meet threshold of 90%/);
  });

  // node names an anonymous function `anonymous_<n>`, and a function of the code may hold that
  // text in its own name.
  it('takes only a whole anonymous_<n> for the name of an anonymous function', async () => {
    const lines = { 1: 1 };
    for (const name of ['is_anonymous_1', 'anonymous_1_kind', 'anonymous_user']) {
      const { exitCode, written } = await merge([
        record('src/a.ts', { lines, functions: [[1, name, 1]] }),
        record('src/a.ts', { lines, functions: [[1, undefined, 0]] }),
      ]);
      assert.equal(exitCode, 1, name);
      assert.match(written, /50\.00% function coverage/, name);
    }
  });

  // As the callbacks of `a.map((x) => x).filter((y) => y)`.
  it('keeps two anonymous functions on one line apart', async () => {
    const { exitCode, written } = await merge([
      record('src/a.ts', {
        lines: { 1: 1 },
        functions: [
          [1, undefined, 1],
          [1, undefined, 0],
        ],
      }),
    ]);
    assert.equal(exitCode, 1, written);
    assert.match(written, /50\.00% function coverage does not meet threshold of 90%/);
  });

  it('knows an anonymous function again when another shard numbers it differently', async () => {
    const lines = linesRun(20, 1, 20);
    const { exitCode, written } = await merge([
      record('src/a.ts', { lines, functions: [[20, undefined, 1]] }),
      record('src/a.ts', {
        lines,
        functions: [
          [5, 'outer', 1],
          [20, undefined, 0],
        ],
      }),
    ]);
    assert.equal(exitCode, 0, written);
  });

  it("counts each file's own function calls in a report that holds several files", async () => {
    const lines = linesRun(10, 1, 10);
    const report = ['src/a.ts', 'src/b.ts']
      .map((file) => record(file, { lines, functions: functionsRun(10, 10) }))
      .join('');
    const { exitCode, written } = await merge([report]);
    assert.equal(exitCode, 0, written);
    assert.match(written, /^src\/b\.ts +\| +100\.00 \| +100\.00 \| +100\.00 \|/m);
  });

  // .github/workflows/ci.yml's Check summary prints the lines between these two.
  it('prints one coverage report over every file, between the markers the CI summary reads', async () => {
    const { written } = await merge([
      record('src/a.ts', { lines: linesRun(10, 1, 10) }),
      record('src/b.ts', { lines: linesRun(10, 1, 10) }),
    ]);
    const report = /start of coverage report([\s\S]*)end of coverage report/.exec(written)?.[1];
    assert.ok(report, written);
    assert.match(report, /a\.ts/);
    assert.match(report, /b\.ts/);
    assert.match(report, /all files/);
  });

  it("fails, naming the report, when a test run's report is not there", async () => {
    const report = record('src/a.ts', { lines: linesRun(10, 1, 10) });
    const { exitCode, written, paths } = await merge([report, report], { missing: 1 });
    assert.equal(exitCode, 1);
    assert.ok(
      written
        .split('\\')
        .join('/')
        .includes(paths[1] ?? '?'),
      written,
    );
  });

  it("fails, naming the report, when a test run's report is not LCOV", async () => {
    const report = record('src/a.ts', { lines: linesRun(10, 1, 10) });
    const { exitCode, written, paths } = await merge([report, 'the run was cut off\n']);
    assert.equal(exitCode, 1);
    assert.ok(
      written
        .split('\\')
        .join('/')
        .includes(paths[1] ?? '?'),
      written,
    );
  });
});

describe('the merged coverage of a run since --base', () => {
  const tests: Affected = {
    kind: 'some',
    files: [
      'test/chaos/c.test.ts',
      'test/unit/a.test.ts',
      'test/unit/b.test.ts',
      'test/unit/d.test.ts',
      'test/unit/e.test.ts',
    ],
  };

  // The merged lcov.info as green reads it.
  const merged = async (reports: string[]) => {
    const { exitCode, written, saved } = await merge(reports, { tests, lcov: true });
    assert.equal(exitCode, 0, written);
    const text = saved.get('lcov.info');
    assert.ok(text !== undefined, `lcov.info was not written: ${[...saved.keys()]}`);
    const read = parseLcov(text, ROOT);
    assert.ok(read.readable);
    return { text, report: read.report };
  };

  it('writes one record per file to lcov.info, with the lines any run ran, under no threshold', async () => {
    const { text, report } = await merged([
      record('src/a.ts', { lines: { 1: 1, 2: 0, 3: 0, 4: 0 } }),
      record('src/a.ts', { lines: { 1: 0, 2: 2, 3: 0, 4: 0 } }),
    ]);
    assert.equal(text.split('\n').filter((line) => line.startsWith('SF:')).length, 1);
    const lines = report.get('src/a.ts');
    assert.ok(lines, `${[...report.keys()]}`);
    assert.deepEqual(
      [1, 2, 3, 4].map((line) => (lines.get(line)?.hits ?? -1) > 0),
      [true, true, false, false],
    );
    assert.deepEqual(
      [3, 4].map((line) => lines.get(line)?.hits),
      [0, 0],
    );
  });

  it('matches the branches of two runs by their line, whatever their block numbers', async () => {
    const lines = { 2: 1, 10: 1 };
    const { report } = await merged([
      record('src/a.ts', { lines, branches: [[10, 1]] }),
      record('src/a.ts', {
        lines,
        branches: [
          [2, 1],
          [10, 0],
        ],
      }),
    ]);
    const merged10 = report.get('src/a.ts');
    assert.deepEqual(merged10?.get(2)?.branches, { taken: 1, total: 1 });
    assert.deepEqual(merged10?.get(10)?.branches, { taken: 1, total: 1 });
  });

  it('keeps two branches on one line apart, each taken when any run took it', async () => {
    const lines = { 7: 1 };
    const { report } = await merged([
      record('src/a.ts', {
        lines,
        branches: [
          [7, 1],
          [7, 0],
        ],
      }),
      record('src/a.ts', {
        lines,
        branches: [
          [7, 0],
          [7, 1],
        ],
      }),
    ]);
    assert.deepEqual(report.get('src/a.ts')?.get(7)?.branches, { taken: 2, total: 2 });
  });

  it('keeps every branch of a line when a later run lists fewer of them', async () => {
    const lines = { 7: 1 };
    const { report } = await merged([
      record('src/a.ts', {
        lines,
        branches: [
          [7, 1],
          [7, 0],
        ],
      }),
      record('src/a.ts', { lines, branches: [[7, 1]] }),
    ]);
    assert.deepEqual(report.get('src/a.ts')?.get(7)?.branches, { taken: 2, total: 2 });
  });

  // The second run leaves out one of the two branches, so it ran it: by order, its second one.
  it('matches the branches of a line from the first one when a run lists fewer of them', async () => {
    const lines = { 7: 1 };
    const { report } = await merged([
      record('src/a.ts', {
        lines,
        branches: [
          [7, 1],
          [7, 0],
        ],
      }),
      record('src/a.ts', { lines, branches: [[7, 0]] }),
    ]);
    assert.deepEqual(report.get('src/a.ts')?.get(7)?.branches, { taken: 2, total: 2 });
  });

  // test/fixtures/merge-coverage/README.md says how the reports were recorded. Each of the two
  // runs leaves out a branch the other lists as not taken.
  it("merges two runs that took different paths into the branches of node's one run of both", async () => {
    const recorded = (name: string): string =>
      readFileSync(
        join(import.meta.dirname, '..', 'fixtures', 'merge-coverage', `${name}.lcov.info`),
        'utf8',
      );
    const branchesOf = (report: CoverageReport) =>
      [...(report.get('.foedrum/tmp/capture/sign.ts') ?? [])]
        .flatMap(([line, { branches }]) => (branches ? [{ line, ...branches }] : []))
        .sort((a, b) => a.line - b.line);
    const both = parseLcov(recorded('both'), ROOT);
    assert.ok(both.readable);
    const expected = branchesOf(both.report);
    assert.deepEqual(
      expected.map(({ line }) => line),
      [1, 3, 4, 7, 10],
    );
    for (const order of [
      ['positive', 'other'],
      ['other', 'positive'],
    ]) {
      const { report } = await merged(order.map(recorded));
      assert.deepEqual(branchesOf(report), expected, order.join(' then '));
    }
  });

  /** The lines of the record of `file` in the LCOV `text`, in a fixed order. */
  const recordOf = (text: string, file: string): string[] => {
    const found = text.split('end_of_record\n').find((each) => each.startsWith(`SF:${file}\n`));
    return (found ?? '')
      .split('\n')
      .filter((line) => line !== '')
      .sort();
  };
  const startingWith = (lines: string[], ...keys: string[]): string[] =>
    lines.filter((line) => keys.includes(line.slice(0, line.indexOf(':'))));
  const TOTALS = ['BRF', 'BRH', 'FNF', 'FNH', 'LF', 'LH'];

  it('writes the functions and the totals of each file into lcov.info', async () => {
    const { text } = await merged([
      [
        record('src/a.ts', {
          lines: { 1: 1, 2: 0, 3: 1 },
          branches: [
            [1, 1],
            [3, 0],
          ],
          functions: [
            [1, 'called', 1],
            [2, 'idle', 0],
          ],
        }),
        record('src/b.ts', { lines: { 1: 1 } }),
      ].join(''),
    ]);
    // Merged again, so the functions are read back as the merge reads any report.
    const again = await merged([text]);
    for (const lcov of [text, again.text]) {
      const a = recordOf(lcov, 'src/a.ts');
      assert.deepEqual(startingWith(a, 'FN'), ['FN:1,called', 'FN:2,idle'], lcov);
      const [idle, called, ...more] = startingWith(a, 'FNDA');
      assert.equal(idle, 'FNDA:0,idle', lcov);
      assert.match(called ?? '', /^FNDA:[1-9]\d*,called$/, lcov);
      assert.deepEqual(more, []);
    }
    assert.deepEqual(startingWith(recordOf(text, 'src/a.ts'), ...TOTALS), [
      'BRF:2',
      'BRH:1',
      'FNF:2',
      'FNH:1',
      'LF:3',
      'LH:2',
    ]);
    assert.deepEqual(startingWith(recordOf(text, 'src/b.ts'), ...TOTALS), [
      'BRF:0',
      'BRH:0',
      'FNF:0',
      'FNH:0',
      'LF:1',
      'LH:1',
    ]);
  });

  it('writes two anonymous functions of one line into lcov.info as two functions', async () => {
    const { text } = await merged([
      record('src/a.ts', {
        lines: { 1: 1 },
        functions: [
          [1, undefined, 1],
          [1, undefined, 0],
        ],
      }),
    ]);
    const again = await merged([text]);
    for (const lcov of [text, again.text]) {
      assert.deepEqual(
        startingWith(recordOf(lcov, 'src/a.ts'), 'FN', 'FNDA', 'FNF', 'FNH'),
        [
          'FN:1,anonymous_0',
          'FN:1,anonymous_1',
          'FNDA:0,anonymous_1',
          'FNDA:1,anonymous_0',
          'FNF:2',
          'FNH:1',
        ],
        lcov,
      );
    }
  });

  it("writes a function's calls summed over the reports into lcov.info", async () => {
    const calling = (times: number): string =>
      record('src/a.ts', { lines: { 1: 1 }, functions: [[1, 'called', times]] });
    const { text } = await merged([calling(2), calling(3)]);
    assert.deepEqual(startingWith(recordOf(text, 'src/a.ts'), 'FNDA'), ['FNDA:5,called'], text);
  });

  it('waits for lcov.info to be written before the merge resolves', async () => {
    const report = record('src/a.ts', { lines: { 1: 1 } });
    const merging = mergeCoverage({
      argv: ['--out=lcov.info', 'shard.lcov'],
      root: ROOT,
      read: async () => report,
      save: async () => {
        await new Promise((done) => setImmediate(done));
        throw new Error('the disk is full');
      },
      write: () => {},
    });
    await assert.rejects(merging, /the disk is full/);
  });

  it("fails when a test run's report is not there", async () => {
    const report = record('src/a.ts', { lines: { 1: 1 } });
    const { exitCode } = await merge([report], { tests, lcov: true, missing: 0 });
    assert.equal(exitCode, 1);
  });

  // V8 reports no block of a function that was never called, so such a run says nothing of them.
  it('takes no branch as run by a run that never called the function declared on its line', async () => {
    const { report } = await merged([
      record('src/a.ts', { lines: { 1: 1 }, functions: [[1, 'f', 0]] }),
      record('src/a.ts', {
        lines: { 1: 1 },
        functions: [[1, 'f', 1]],
        branches: [
          [1, 1],
          [1, 0],
        ],
      }),
    ]);
    assert.deepEqual(report.get('src/a.ts')?.get(1)?.branches, { taken: 1, total: 2 });
  });

  it('takes no branch as run by a run whose report does not list its line', async () => {
    const { report } = await merged([
      record('src/a.ts', { lines: { 2: 1 } }),
      record('src/a.ts', { lines: { 1: 1 }, branches: [[1, 0]] }),
    ]);
    assert.deepEqual(report.get('src/a.ts')?.get(1)?.branches, { taken: 0, total: 1 });
  });

  it('writes the files in the order of their names, whatever order the runs list them', async () => {
    const lines = { 1: 1 };
    const { text } = await merged([
      record('src/c.ts', { lines }),
      [record('src/a.ts', { lines }), record('src/b.ts', { lines })].join(''),
    ]);
    assert.deepEqual(
      text.split('\n').filter((line) => line.startsWith('SF:')),
      ['SF:src/a.ts', 'SF:src/b.ts', 'SF:src/c.ts'],
    );
  });

  it('leaves out a file outside the checkout', async () => {
    const { report } = await merged([
      [
        record('../elsewhere.ts', { lines: { 1: 0 } }),
        record('src/a.ts', { lines: { 1: 1 } }),
      ].join(''),
    ]);
    assert.deepEqual([...report.keys()], ['src/a.ts']);
  });
});

describe('the printed coverage report', () => {
  it('names the lines no run ran, those in a row as one range', async () => {
    const lines = linesRun(100, 1, 100);
    for (const line of [3, 4, 5, 9]) lines[line] = 0;
    const { exitCode, written } = await merge([record('src/a.ts', { lines })]);
    assert.equal(exitCode, 0, written);
    assert.match(written, /^src\/a\.ts +\| +96\.00 \|.*\| 3-5 9$/m);
  });

  it('names them by line number when a later run lists an earlier line', async () => {
    const { written } = await merge([
      record('src/a.ts', { lines: { 1: 1, 5: 0 } }),
      record('src/a.ts', { lines: { 3: 0, 4: 0 } }),
    ]);
    assert.match(written, /^src\/a\.ts +\|.*\| 3-5$/m);
  });

  // So a threshold error written after it does not land on the end marker's line.
  it('ends the coverage report with a final newline', async () => {
    const { written } = await merge([record('src/a.ts', { lines: { 1: 1 } })]);
    assert.ok(written.endsWith('end of coverage report\n'), JSON.stringify(written));
  });

  // Where the column separators of the header and of each row stand.
  const columnsOf = (written: string): string[] =>
    written
      .split('\n')
      .filter((line) => line.includes('|'))
      .map((row) => [...row.matchAll(/\|/g)].map(({ index }) => index).join(','));

  it('lines up its columns when every file name is shorter than "all files"', async () => {
    const { written } = await merge([record('src/a.ts', { lines: { 1: 1 } })]);
    const columns = columnsOf(written);
    assert.equal(columns.length, 3, written);
    assert.equal(new Set(columns).size, 1, written);
  });

  it('lines up its columns when a file name is longer than "all files"', async () => {
    const lines = { 1: 1 };
    const { written } = await merge([
      record('src/a.ts', { lines }),
      record('src/formats/coverage-report.ts', { lines }),
    ]);
    const columns = columnsOf(written);
    assert.equal(columns.length, 4, written);
    assert.equal(new Set(columns).size, 1, written);
  });
});

// The script runs as the main module of a worker thread, so no process starts.
describe('node scripts/merge-coverage.ts', () => {
  const run = async (argv: string[]) => {
    const script = new Worker(new URL('../../scripts/merge-coverage.ts', import.meta.url), {
      argv,
      execArgv: [],
      stdout: true,
    });
    const exited = new Promise<number>((done, failed) => {
      script.once('exit', done).once('error', failed);
    });
    let written = '';
    for await (const chunk of script.stdout) written += chunk;
    return { exitCode: await exited, written };
  };

  it('exits with 1 when a report it is given is not there', async () => {
    const { exitCode, written } = await run(['no-such-report.lcov']);
    assert.equal(exitCode, 1, written);
    assert.match(written, /coverage report no-such-report\.lcov could not be read/);
  });

  it('writes the merged LCOV to the path --out names', async (t) => {
    const dir = makeTempDir('merge-coverage');
    t.after(dir.remove);
    const report = join(dir.path, 'shard.lcov');
    const out = join(dir.path, 'lcov.info');
    writeFileSync(report, record('src/a.ts', { lines: { 1: 1 } }));
    const { exitCode, written } = await run([report, '--out', out]);
    assert.equal(exitCode, 0, written);
    const text = readFileSync(out, 'utf8');
    assert.ok(text.startsWith('SF:src/a.ts\n') && text.endsWith('\nend_of_record\n'), text);
    assert.deepEqual(text.split('\n').sort(), [
      '',
      'BRF:0',
      'BRH:0',
      'DA:1,1',
      'FNF:0',
      'FNH:0',
      'LF:1',
      'LH:1',
      'SF:src/a.ts',
      'end_of_record',
    ]);
  });
});

// A test run's spec output would end with the coverage of that run alone, under the same markers
// as the merged report.
describe('the spec output of a test run', () => {
  const events: TestEvent[] = [{ type: 'test:pass' }, { type: 'test:coverage' }];
  const shown = async (execArgv: string[]) => {
    const source = (async function* () {
      yield* events;
    })();
    const types: string[] = [];
    for await (const { type } of withoutMergedCoverage(source, execArgv)) types.push(type);
    return types;
  };

  it("has no coverage report of its own when the check merges the run's coverage", async () => {
    const shard = checkSteps(npmCli).find(isShard);
    assert.deepEqual(await shown(shard?.args ?? []), ['test:pass']);
  });

  it('keeps it in a run whose coverage is not merged, as npm test', async () => {
    const args = ['--test', '--experimental-test-coverage'];
    assert.deepEqual(await shown(args), ['test:pass', 'test:coverage']);
  });

  // What scripts/spec-reporter.ts prints in a process started with `execArgv`, for a note and a
  // coverage event.
  const printed = async (t: TestContext, execArgv: string[]): Promise<string> => {
    // By a URL tsc does not follow: the `compose` the reporter imports is missing from the node
    // types.
    const url = new URL('../../scripts/spec-reporter.ts', import.meta.url).href;
    const { default: specReporter } = (await import(url)) as {
      default: (source: AsyncIterable<unknown>) => AsyncIterable<string>;
    };
    const percentages = {
      coveredLinePercent: 100,
      coveredBranchPercent: 100,
      coveredFunctionPercent: 100,
    };
    const source = (async function* () {
      yield { type: 'test:diagnostic', data: { nesting: 0, message: 'a note' } };
      yield {
        type: 'test:coverage',
        data: {
          nesting: 0,
          summary: { workingDirectory: ROOT, files: [], totals: percentages },
        },
      };
    })();
    t.mock.property(process, 'execArgv', execArgv);
    let output = '';
    for await (const chunk of specReporter(source)) output += chunk;
    return output;
  };

  it("prints no coverage report in a shard's spec output", async (t) => {
    const shard = checkSteps(npmCli).find(isShard);
    const output = await printed(t, shard?.args ?? []);
    assert.match(output, /a note/);
    assert.doesNotMatch(output, /coverage report/);
  });

  it("prints the coverage report in npm test's spec output", async (t) => {
    const output = await printed(t, ['--test', '--experimental-test-coverage']);
    assert.match(output, /start of coverage report[\s\S]*end of coverage report/);
  });
});
