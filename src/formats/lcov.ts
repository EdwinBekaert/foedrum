// LCOV as a coverage report (docs/design/checks/red-proof.md): `SF` starts a file, `DA` a line, `BRDA` a branch,
// `end_of_record` ends the file. Pure.

import {
  type CoveredLine,
  type ReadCoverage,
  reportPath,
  type WrittenFrom,
} from './coverage-report.ts';

// `DA:<line>,<hits>[,<checksum>]` and `BRDA:<line>,<block>,<branch>,<taken>`, `-` for a block
// that never ran.
const DA = /^DA:(\d+),(\d+)(?:,[^,]*)?$/;
const BRDA = /^BRDA:(\d+),[^,]+,[^,]+,(\d+|-)$/;

/** What every record of one file says of it. */
interface FileRecords {
  hits: Map<number, number>;
  /** Each line's branches in the report's order, and whether any record took each. */
  branches: Map<number, boolean[]>;
  /** Of a line, the fewest branches a record that speaks for it listed there. */
  fewest: Map<number, number>;
}

const noRecords = (): FileRecords => ({ hits: new Map(), branches: new Map(), fewest: new Map() });

interface OpenRecord {
  /** Outside the root it is in no file of the report: its lines are read, and left out. */
  of: FileRecords;
  /** How many branches this record has listed on each line. */
  listed: Map<number, number>;
  ran: Set<number>;
  /** The line of each `FN`, in order: the nth `FNDA` counts the nth of them. */
  functions: number[];
  counted: number;
  /** The lines of the functions the run never called. */
  uncalled: Set<number>;
}

// node leaves out a branch that ran as often as the code around it, so a record that ran a line
// took what it does not list there. It says nothing with no branch data at all, or of the line of
// a function it never called, whose blocks V8 does not list.
const close = ({ of, listed, ran, uncalled }: OpenRecord): void => {
  if (listed.size === 0) return;
  for (const line of ran) {
    if (uncalled.has(line)) continue;
    const count = listed.get(line) ?? 0;
    of.fewest.set(line, Math.min(of.fewest.get(line) ?? count, count));
  }
};

/** Only the lines LCOV lists as executable: a branch on any other line is not judged. */
const coveredLines = ({ hits, branches, fewest }: FileRecords): Map<number, CoveredLine> =>
  new Map(
    [...hits].map(([number, count]) => {
      const listed = branches.get(number);
      if (listed === undefined) return [number, { hits: count }];
      const omitted = fewest.get(number) ?? listed.length;
      const taken = listed.filter((was, place) => was || place >= omitted).length;
      return [number, { hits: count, branches: { taken, total: listed.length } }];
    }),
  );

/**
 * The lines of an LCOV report, its paths relative to `root`, or why it is not one. A relative path
 * is under the folder `writtenFrom` gives.
 */
export function parseLcov(
  text: string,
  root: string,
  writtenFrom: WrittenFrom = () => '',
): ReadCoverage {
  const files = new Map<string, FileRecords>();
  let records = 0;
  let record: OpenRecord | undefined;
  const end = (): void => {
    if (record !== undefined) close(record);
    record = undefined;
  };
  const lines = text
    .replace(/^﻿/, '')
    .split('\n')
    .map((line) => line.trim());
  const folder = writtenFrom(
    lines.flatMap((line) => (line.startsWith('SF:') ? [line.slice(3)] : [])),
  );
  for (const [index, line] of lines.entries()) {
    if (line.startsWith('SF:')) {
      end();
      records += 1;
      const file = reportPath(line.slice(3), root, folder);
      const of = (file === undefined ? undefined : files.get(file)) ?? noRecords();
      if (file !== undefined) files.set(file, of);
      record = {
        of,
        listed: new Map(),
        ran: new Set(),
        functions: [],
        counted: 0,
        uncalled: new Set(),
      };
    } else if (line === 'end_of_record') {
      end();
    } else if (record !== undefined && line.startsWith('FN:')) {
      record.functions.push(Number.parseInt(line.slice(3), 10));
    } else if (record !== undefined && line.startsWith('FNDA:')) {
      const at = record.functions[record.counted++];
      if (at !== undefined && Number.parseInt(line.slice(5), 10) === 0) record.uncalled.add(at);
    } else if (record !== undefined && line.startsWith('DA:')) {
      const [, number = '', hits = ''] = DA.exec(line) ?? [];
      // By its number: the report is the tested code's output, and its text stays out of a reason.
      if (number === '') return { readable: false, reason: `its line ${index + 1} is not LCOV` };
      const at = Number(number);
      record.of.hits.set(at, Math.max(record.of.hits.get(at) ?? 0, Number(hits)));
      if (Number(hits) > 0) record.ran.add(at);
    } else if (record !== undefined && line.startsWith('BRDA:')) {
      const [, number = '', taken = ''] = BRDA.exec(line) ?? [];
      if (number === '') return { readable: false, reason: `its line ${index + 1} is not LCOV` };
      const at = Number(number);
      // LCOV gives a branch no column: the records of a file match a line's branches by their order.
      const place = record.listed.get(at) ?? 0;
      record.listed.set(at, place + 1);
      const branches = record.of.branches.get(at) ?? [];
      branches[place] ||= taken !== '-' && Number(taken) > 0;
      record.of.branches.set(at, branches);
    }
  }
  end();
  // An empty text is the report of a run no test reached, which lists no file.
  if (records === 0 && text.trim() !== '')
    return { readable: false, reason: 'it has no SF record' };
  const report = new Map([...files].map(([file, of]) => [file, coveredLines(of)]));
  return { readable: true, report };
}
