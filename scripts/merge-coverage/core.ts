// What `node scripts/merge-coverage.ts` does: the step of npm run check that runs once every test
// run has ended. It merges the LCOV reports of the unit shards and of the property and chaos run
// into one report, and in CI's full run holds that report to npm test's coverage thresholds.

import { parseArgs } from 'node:util';
import { reportPath } from '../../src/formats/coverage-report.ts';
import { parseLcov } from '../../src/formats/lcov.ts';

export interface MergeCoverageOptions {
  /** The step's arguments after the script's path, as checkSteps gives them. */
  argv: string[];
  /** The checkout, which the reports' paths are relative to. */
  root: string;
  /** Reads a report; it rejects for one that is not there. */
  read: (path: string) => Promise<string>;
  /** Writes the merged LCOV. */
  save: (path: string, text: string) => Promise<void>;
  write: (text: string) => void;
}

// One report's record of one file.
interface FileRecord {
  // Line number to hits.
  lines: Map<number, number>;
  // Line number to whether each of its branches was taken, in the report's order.
  branches: Map<number, boolean[]>;
  // In the report's order.
  functions: { line: number; name: string; count: number }[];
}

const emptyRecord = (): FileRecord => ({ lines: new Map(), branches: new Map(), functions: [] });

// The values of each `FN:`, `FNDA:`, `DA:` and `BRDA:` line of a report that parseLcov read.
const recordsIn = (text: string, root: string): [string, FileRecord][] => {
  const records: [string, FileRecord][] = [];
  let record = emptyRecord();
  // How many FNDA lines the record had: each counts the function of the FN line at its place.
  let counted = 0;
  for (const line of text.split('\n')) {
    const at = line.indexOf(':');
    const key = line.slice(0, at);
    const value = line.slice(at + 1).trim();
    const [first = '', second = '', , taken = ''] = value.split(',');
    if (key === 'SF') {
      record = emptyRecord();
      counted = 0;
      const file = reportPath(value, root);
      if (file !== undefined) records.push([file, record]);
    } else if (key === 'FN') {
      // node names an anonymous function by its place in this report's list.
      const name = /^anonymous_\d+$/.test(second) ? '' : second;
      record.functions.push({ line: Number(first), name, count: 0 });
    } else if (key === 'FNDA') {
      const named = record.functions[counted++];
      if (named !== undefined) named.count = Number(first);
    } else if (key === 'DA') {
      record.lines.set(Number(first), Number(second));
    } else if (key === 'BRDA') {
      const listed = record.branches.get(Number(first)) ?? [];
      record.branches.set(Number(first), [...listed, Number(taken) > 0]);
    }
  }
  return records;
};

interface MergedFile {
  lines: Map<number, number>;
  // Line number to whether each of its branches was taken.
  branches: Map<number, boolean[]>;
  // By line, name and place among the functions of that line and name.
  functions: Map<string, FileRecord['functions'][number]>;
}

// Whether the run of `record` ran `line` with every block of it listed: V8 lists no block of a
// function that was never called.
const ran = ({ lines, functions }: FileRecord, line: number): boolean =>
  (lines.get(line) ?? 0) > 0 && !functions.some((f) => f.line === line && f.count === 0);

// One file's records as one. node's report leaves out a branch that ran as often as the code around
// it, so a branch a record does not list counts as taken by its run when that run ran the line.
// LCOV gives a branch no column: the branches of one line are matched by their order.
const mergeFile = (records: readonly FileRecord[]): MergedFile => {
  const lines = new Map<number, number>();
  const functions: MergedFile['functions'] = new Map();
  const totals = new Map<number, number>();
  for (const record of records) {
    for (const [line, hits] of record.lines) lines.set(line, (lines.get(line) ?? 0) + hits);
    const places = new Map<string, number>();
    for (const { line, name, count } of record.functions) {
      const named = `${line},${name}`;
      const place = places.get(named) ?? 0;
      places.set(named, place + 1);
      const key = `${named},${place}`;
      functions.set(key, { line, name, count: (functions.get(key)?.count ?? 0) + count });
    }
    for (const [line, listed] of record.branches) {
      totals.set(line, Math.max(totals.get(line) ?? 0, listed.length));
    }
  }
  const branches = new Map(
    [...totals].map(([line, total]) => [
      line,
      Array.from({ length: total }, (_, at) =>
        records.some((record) => record.branches.get(line)?.[at] ?? ran(record, line)),
      ),
    ]),
  );
  return { lines, branches, functions };
};

const METRICS = ['lines', 'branches', 'functions'] as const;
type Metric = (typeof METRICS)[number];

// Of each metric, how many of the file's ran and how many it has.
const countsOf = ({ lines, branches, functions }: MergedFile): Record<Metric, boolean[]> => ({
  lines: [...lines.values()].map((hits) => hits > 0),
  branches: [...branches.values()].flat(),
  functions: [...functions.values()].map(({ count }) => count > 0),
});

// The two total lines LCOV gives a metric: how many there are and how many ran.
const summed = (found: string, hit: string, ran: readonly boolean[]): string[] => [
  `${found}:${ran.length}`,
  `${hit}:${ran.filter(Boolean).length}`,
];

const lcovOf = (files: readonly [string, MergedFile][]): string =>
  files
    .flatMap(([file, merged]) => {
      const counts = countsOf(merged);
      // FNDA lines are read by their place, so they keep the order of the FN lines. An anonymous
      // function gets the name node gives it, which the reader takes back as none.
      const functions = [...merged.functions.values()].map(({ line, name, count }, at) => ({
        line,
        name: name || `anonymous_${at}`,
        count,
      }));
      return [
        `SF:${file}`,
        ...functions.map(({ line, name }) => `FN:${line},${name}`),
        ...functions.map(({ name, count }) => `FNDA:${count},${name}`),
        ...summed('FNF', 'FNH', counts.functions),
        ...[...merged.branches].flatMap(([line, taken]) =>
          taken.map((ok, at) => `BRDA:${line},${at},0,${ok ? 1 : 0}`),
        ),
        ...summed('BRF', 'BRH', counts.branches),
        ...[...merged.lines].map(([line, hits]) => `DA:${line},${hits}`),
        ...summed('LF', 'LH', counts.lines),
        'end_of_record',
      ];
    })
    .map((line) => `${line}\n`)
    .join('');

const percentOf = (ran: readonly boolean[]): number =>
  ran.length === 0 ? 100 : (ran.filter(Boolean).length / ran.length) * 100;

// Of one metric, the counts of every file together.
const totalOf = (files: readonly [string, MergedFile][], metric: Metric): boolean[] =>
  files.flatMap(([, merged]) => countsOf(merged)[metric]);

// The lines no run ran, those in a row as one range.
const uncoveredOf = (lines: ReadonlyMap<number, number>): string => {
  const ranges: [number, number][] = [];
  for (const [line, hits] of [...lines].sort(([a], [b]) => a - b)) {
    if (hits > 0) continue;
    const last = ranges.at(-1);
    if (last !== undefined && line === last[1] + 1) last[1] = line;
    else ranges.push([line, line]);
  }
  return ranges.map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`)).join(' ');
};

// The report between the markers node's own has, which the CI summary reads.
const reportOf = (files: readonly [string, MergedFile][]): string => {
  const width = Math.max('all files'.length, ...files.map(([file]) => file.length));
  const row = (name: string, counts: Record<Metric, boolean[]>, uncovered: string) =>
    `${name.padEnd(width)} | ${METRICS.map((metric) => percentOf(counts[metric]).toFixed(2).padStart(8)).join(' | ')} | ${uncovered}`;
  const all = {
    lines: totalOf(files, 'lines'),
    branches: totalOf(files, 'branches'),
    functions: totalOf(files, 'functions'),
  };
  return [
    'start of coverage report',
    `${'file'.padEnd(width)} |   line % | branch % |  funcs % | uncovered lines`,
    ...files.map(([file, merged]) => row(file, countsOf(merged), uncoveredOf(merged.lines))),
    row('all files', all, ''),
    'end of coverage report',
    '',
  ].join('\n');
};

// The name node's own report gives each metric in the line that says it is below its threshold.
const SINGULAR: Record<Metric, string> = {
  lines: 'line',
  branches: 'branch',
  functions: 'function',
};

/** Resolves to the exit code. */
export const mergeCoverage = async ({
  argv,
  root,
  read,
  save,
  write,
}: MergeCoverageOptions): Promise<number> => {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      lines: { type: 'string' },
      branches: { type: 'string' },
      functions: { type: 'string' },
      out: { type: 'string' },
    },
    allowPositionals: true,
  });
  const records = new Map<string, FileRecord[]>();
  for (const path of positionals) {
    let text: string;
    try {
      text = await read(path);
    } catch (error) {
      write(`the coverage report ${path} could not be read: ${(error as Error).message}\n`);
      return 1;
    }
    const lcov = parseLcov(text, root);
    if (!lcov.readable) {
      write(`the coverage report ${path} is not read: ${lcov.reason}\n`);
      return 1;
    }
    for (const [file, record] of recordsIn(text, root)) {
      records.set(file, [...(records.get(file) ?? []), record]);
    }
  }
  const files = [...records]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([file, of]): [string, MergedFile] => [file, mergeFile(of)]);
  if (values.out !== undefined) await save(values.out, lcovOf(files));
  write(reportOf(files));
  let exitCode = 0;
  for (const metric of METRICS) {
    const threshold = values[metric];
    const percent = percentOf(totalOf(files, metric));
    if (threshold === undefined || percent >= Number(threshold)) continue;
    write(
      `Error: ${percent.toFixed(2)}% ${SINGULAR[metric]} coverage does not meet threshold of ${threshold}%.\n`,
    );
    exitCode = 1;
  }
  return exitCode;
};
