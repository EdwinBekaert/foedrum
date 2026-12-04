// The uncovered-line check (ADR 0274): after a passing test reading in a repository with a test map,
// every line the batch's change added in a code area must have run, in the union of the modules'
// coverage reports, each of its branches too where the report has branch data. Pure.

import { shown } from '../formats/coverage-files.ts';
import type { CoverageReport, CoveredLine } from '../formats/coverage-report.ts';
import { areaOf, type EffectiveModule } from './test-map.ts';

/** A file of the batch's change at the step's tip, and the lines it added there. */
export interface ChangedFile {
  path: string;
  addedAt: readonly number[];
}

/** A changed line no test ran: its file, its number, and whether only a branch on it did not. */
export interface UncoveredLine {
  file: string;
  line: number;
  branch: boolean;
}

/** What the check found: the lines that fail it, and the files and modules it did not measure. */
export interface CoverageVerdict {
  uncovered: UncoveredLine[];
  /** Changed code files a tool that leaves unloaded files out (LCOV) did not list. */
  notLoaded: string[];
  /** Changed code files no Cobertura report lists: they have no executable lines (ADR 0288). */
  noLines: string[];
  /** Changed files outside every code and test area: data, docs, config. */
  outside: string[];
  /** The modules with `coverage: none` whose code the change touched. */
  unmeasured: string[];
}

/** The lines of `path` in `report`, its name compared in either case where `foldCase`. */
export const linesIn = (
  report: CoverageReport,
  path: string,
  foldCase: boolean,
): ReadonlyMap<number, CoveredLine> | undefined => {
  const exact = report.get(path);
  if (exact !== undefined || !foldCase) return exact;
  const folded = path.toLowerCase();
  return [...report].find(([file]) => file.toLowerCase() === folded)?.[1];
};

/** Judges the batch's changed files against the union of the reports. */
export const judgeCoverage = ({
  modules,
  changed,
  report,
  foldCase,
}: {
  modules: readonly EffectiveModule[];
  changed: readonly ChangedFile[];
  report: CoverageReport;
  foldCase: boolean;
}): CoverageVerdict => {
  const verdict: CoverageVerdict = {
    uncovered: [],
    notLoaded: [],
    noLines: [],
    outside: [],
    unmeasured: [],
  };
  for (const { path, addedAt } of changed) {
    const area = areaOf(modules, path, foldCase);
    if (area === undefined) {
      verdict.outside.push(path);
      continue;
    }
    // A test is not code a test must run.
    if (area.area === 'tests') continue;
    const { coverage } = modules.find(({ module }) => module.name === area.module)?.module ?? {};
    if (coverage === undefined) continue;
    if (coverage === 'none') {
      if (!verdict.unmeasured.includes(area.module)) verdict.unmeasured.push(area.module);
      continue;
    }
    const lines = linesIn(report, path, foldCase);
    if (lines === undefined && report.size === 0 && coverage.format === 'lcov') {
      // An LCOV that lists no file is a run no test reached: no file is one a test left unloaded,
      // so every line the change added in code is one no test runs (ADR 0544).
      for (const line of addedAt) verdict.uncovered.push({ file: path, line, branch: false });
      continue;
    }
    if (lines === undefined) {
      // coverlet lists every file with a sequence point, run or not, so one no report holds has no
      // executable line, such as an interface or a project file (ADR 0288); Node leaves out every
      // file no test loaded, as it does a types-only one no test could run.
      (coverage.format === 'cobertura' ? verdict.noLines : verdict.notLoaded).push(path);
      continue;
    }
    for (const line of addedAt) {
      // Only the lines a report lists as executable are judged.
      const covered = lines.get(line);
      if (covered === undefined) continue;
      if (covered.hits === 0) verdict.uncovered.push({ file: path, line, branch: false });
      else if (covered.branches !== undefined && covered.branches.taken < covered.branches.total) {
        verdict.uncovered.push({ file: path, line, branch: true });
      }
    }
  }
  return verdict;
};

/**
 * One file's uncovered lines as ranges: lines in a row as `158–159`, and a line whose branch is not
 * taken apart from the range beside it, with its note.
 */
const rangesOf = (lines: readonly UncoveredLine[]): string => {
  const ranges: { from: number; to: number; branch: boolean }[] = [];
  for (const { line, branch } of [...lines].sort((a, b) => a.line - b.line)) {
    const last = ranges.at(-1);
    if (!branch && last !== undefined && !last.branch && last.to + 1 === line) last.to = line;
    else ranges.push({ from: line, to: line, branch });
  }
  return ranges
    .map(({ from, to, branch }) => {
      const range = from === to ? `${from}` : `${from}–${to}`;
      return branch ? `${range} (branch not taken)` : range;
    })
    .join(', ');
};

/**
 * The check's reason for uncovered lines: each file once, in the order of the change's files, with
 * the ranges of its lines (ADR 0428).
 */
export const uncoveredReason = (lines: readonly UncoveredLine[]): string => {
  const byFile = new Map<string, UncoveredLine[]>();
  for (const each of lines) {
    const own = byFile.get(each.file);
    if (own === undefined) byFile.set(each.file, [each]);
    else own.push(each);
  }
  const files = [...byFile].map(
    ([file, own]) => `${shown(file)}: ${own.length === 1 ? 'line' : 'lines'} ${rangesOf(own)}`,
  );
  const count = `${lines.length} changed line${lines.length === 1 ? '' : 's'} no test runs`;
  return byFile.size === 1 ? `${count}, all in ${files.join('')}` : `${count}: ${files.join('; ')}`;
};
