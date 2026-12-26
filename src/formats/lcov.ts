// LCOV as a coverage report (docs/design/checks/red-proof.md): `SF` starts a file, `DA` a line, `BRDA` a branch,
// `end_of_record` ends the file. Pure.

import { type CoveredLine, type ReadCoverage, reportPath } from './coverage-report.ts';

// `DA:<line>,<hits>[,<checksum>]` and `BRDA:<line>,<block>,<branch>,<taken>`, `-` for a block
// that never ran.
const DA = /^DA:(\d+),(\d+)(?:,[^,]*)?$/;
const BRDA = /^BRDA:(\d+),[^,]+,[^,]+,(\d+|-)$/;

/** The lines of an LCOV report, its paths relative to `root`, or why it is not one. */
/** What every record of one file says of it. */
interface FileRecords {
  hits: Map<number, number>;
  /** Each line's branches in the report's order, and whether any record took each. */
  branches: Map<number, boolean[]>;
}

const noRecords = (): FileRecords => ({ hits: new Map(), branches: new Map() });

/** Only the lines LCOV lists as executable: a branch on any other line is not judged. */
const coveredLines = ({ hits, branches }: FileRecords): Map<number, CoveredLine> =>
  new Map(
    [...hits].map(([number, count]) => {
      const listed = branches.get(number);
      if (listed === undefined) return [number, { hits: count }];
      const taken = listed.filter(Boolean).length;
      return [number, { hits: count, branches: { taken, total: listed.length } }];
    }),
  );

/** The lines of an LCOV report, its paths relative to `root`, or why it is not one. */
export function parseLcov(text: string, root: string): ReadCoverage {
  const files = new Map<string, FileRecords>();
  let records = 0;
  let record:
    | {
        /** Outside the root it is in no file of the report: its lines are read, and left out. */
        of: FileRecords;
        /** How many branches this record has listed on each line. */
        listed: Map<number, number>;
      }
    | undefined;
  for (const [index, raw] of text.replace(/^﻿/, '').split('\n').entries()) {
    const line = raw.trim();
    if (line.startsWith('SF:')) {
      records += 1;
      const file = reportPath(line.slice(3), root);
      const of = (file === undefined ? undefined : files.get(file)) ?? noRecords();
      if (file !== undefined) files.set(file, of);
      record = { of, listed: new Map() };
    } else if (line === 'end_of_record') {
      record = undefined;
    } else if (record !== undefined && line.startsWith('DA:')) {
      const [, number = '', hits = ''] = DA.exec(line) ?? [];
      // By its number: the report is the tested code's output, and its text stays out of a reason.
      if (number === '') return { readable: false, reason: `its line ${index + 1} is not LCOV` };
      const at = Number(number);
      record.of.hits.set(at, Math.max(record.of.hits.get(at) ?? 0, Number(hits)));
    } else if (record !== undefined && line.startsWith('BRDA:')) {
      const [, number = '', taken = ''] = BRDA.exec(line) ?? [];
      if (number === '') return { readable: false, reason: `its line ${index + 1} is not LCOV` };
      const at = Number(number);
      // LCOV gives a branch no column: the records of a file match a line's branches by their order.
      const place = record.listed.get(at) ?? 0;
      record.listed.set(at, place + 1);
      const branches = record.of.branches.get(at) ?? [];
      branches[place] = branches[place] === true || (taken !== '-' && Number(taken) > 0);
      record.of.branches.set(at, branches);
    }
  }
  // An empty text is the report of a run no test reached, which lists no file.
  if (records === 0 && text.trim() !== '')
    return { readable: false, reason: 'it has no SF record' };
  const report = new Map([...files].map(([file, of]) => [file, coveredLines(of)]));
  return { readable: true, report };
}
