// What `node scripts/test-changed.ts --base <commit>` runs: the test files closest to the change
// since the commit, with a TAP report and LCOV in .foedrum/tmp. The shell (scripts/test-changed.ts)
// finds the change, writes the reports and starts node.

import { parseArgs } from 'node:util';
import { linesIn, type UncoveredLine, uncoveredReason } from '../../src/checks/uncovered.ts';
import { parseLcov } from '../../src/formats/lcov.ts';
import { parseDiff } from '../../src/formats/unified-diff.ts';
import { foldsCase } from '../../src/platform/paths.ts';
import type { Affected, Reach } from '../affected-tests/core.ts';
import { assertFullCommitId, TEST_COMMAND, TEST_GLOB, withinCommandLine } from '../check.ts';

/**
 * Node's arguments for the tests to run, with the line that says why every test file runs when
 * they all do (empty otherwise); or no tests to run, with the empty passing TAP report and the
 * empty LCOV the shell writes in their place, and the line that says so.
 */
export type TestChangedPlan =
  | { kind: 'run'; args: string[]; says: string }
  | { kind: 'empty'; tap: string; lcov: string; says: string };

// Where the Brewery's test map reads the run's report and coverage.
export const TAP_REPORT = '.foedrum/tmp/test-report.tap';
export const LCOV_REPORT = '.foedrum/tmp/coverage.lcov';

// The Brewery's test line without npm test's coverage thresholds, which a part of the suite cannot
// meet, and with a report of each kind in .foedrum/tmp.
const OPTIONS = [
  ...TEST_COMMAND,
  '--experimental-test-coverage',
  '--test-reporter=tap',
  `--test-reporter-destination=${TAP_REPORT}`,
  '--test-reporter=lcov',
  `--test-reporter-destination=${LCOV_REPORT}`,
];

// The files whose lines an empty LCOV names: the printout has no test map, so a docs or data file
// of the change is not one.
const CODE_FILE = /\.[cm]?[jt]s$/;

/** The options of the command line: `--base` and `--merged`, each a string when given. */
const optionsOf = (argv: string[]) =>
  parseArgs({ args: argv, options: { base: { type: 'string' }, merged: { type: 'string' } } })
    .values;

/** The `--base` of the command line, a full commit id; it throws when it is missing or is not one. */
export const baseOf = (argv: string[]): string => {
  const { base } = optionsOf(argv);
  if (base === undefined) throw new Error('--base <commit> is needed');
  assertFullCommitId(base);
  return base;
};

/**
 * The `--merged` of the command line, the base the checked tip holds, a full commit id; undefined
 * when it is not given. It throws when it is not one.
 */
const mergedOf = (argv: string[]): string | undefined => {
  const { merged } = optionsOf(argv);
  if (merged !== undefined) assertFullCommitId(merged, '--merged');
  return merged;
};

/**
 * The plan for the change since `--base`, a full commit id, which `affected` reads, the files only
 * main changed left out when `--merged` names the base the tip holds (ADR 1834); it throws, before
 * reading anything, when `--base` is missing or either is not a full commit id.
 */
export const planTestChanged = async (
  argv: string[],
  affected: (base: string, reach: Reach, merged?: string) => Promise<Affected>,
): Promise<TestChangedPlan> => {
  const base = baseOf(argv);
  const merged = mergedOf(argv);
  // The test files closest to the change; the pull request's checks run every one.
  // Files past the command-line limit run as every test file (ADR 1856).
  const reached = withinCommandLine(await affected(base, 'direct', merged), OPTIONS);
  if (reached.kind === 'all') {
    return {
      kind: 'run',
      args: [...OPTIONS, TEST_GLOB],
      says: `Every test file runs: ${reached.why}.\n`,
    };
  }
  if (reached.files.length === 0) {
    return {
      kind: 'empty',
      tap: 'TAP version 13\n1..0\n# tests 0\n# pass 0\n# fail 0\n',
      lcov: '',
      says: 'No test file reached by the change: no tests run.\n',
    };
  }
  return { kind: 'run', args: [...OPTIONS, ...reached.files], says: '' };
};

/**
 * Runs a plan of tests to run: writes why every test file runs, when it says, then takes a check
 * slot through `gate`, runs node with the plan's arguments through `run` and gives the slot back,
 * also when the run throws; resolves to the run's exit code.
 */
export const runPlannedTests = async ({
  plan,
  write,
  gate,
  run,
}: {
  plan: Extract<TestChangedPlan, { kind: 'run' }>;
  write: (text: string) => void;
  gate: () => Promise<() => void>;
  run: (args: string[]) => Promise<number>;
}): Promise<number> => {
  write(plan.says);
  // A brewer's session holds a check slot while it runs the tests (ADR 1788).
  const release = await gate();
  try {
    return await run(plan.args);
  } finally {
    release();
  }
};

/**
 * What the shell prints after the run: the lines the change added that the run's LCOV shows no test
 * ran, a branch not taken included, worded as green's uncovered-line check words them; nothing
 * when none. `diff` is `git diff --no-color --no-renames --unified=0` since `--base`, and `root` the
 * checkout the LCOV's paths are read against. A file's name is looked up in either case where the
 * platform's file system folds it, as green looks it up (`foldCase`, this platform's by default).
 * It throws for an LCOV that is there and is not LCOV.
 */
export const untestedChangedLines = ({
  lcov,
  diff,
  root,
  foldCase = foldsCase(),
}: {
  lcov: string;
  diff: string;
  root: string;
  foldCase?: boolean;
}): string => {
  const read = parseLcov(lcov, root);
  // Text that is not LCOV (a run cut off partway) is not taken for a report with nothing in it.
  if (!read.readable) throw new Error(`the LCOV is not read: ${read.reason}`);
  // An LCOV that lists no file is a run no test reached: each line a code file gained is one no
  // test runs, as green judges it.
  const reached = read.report.size > 0;
  const untested: UncoveredLine[] = [];
  for (const { newPath: file = '', addedAt = [] } of parseDiff(diff)) {
    if (!reached) {
      if (CODE_FILE.test(file)) {
        for (const line of addedAt) untested.push({ file, line, branch: false });
      }
      continue;
    }
    const lines = linesIn(read.report, file, foldCase);
    for (const line of addedAt) {
      // Only the lines the report lists as executable, as green judges them.
      const covered = lines?.get(line);
      if (covered === undefined) continue;
      if (covered.hits === 0) untested.push({ file, line, branch: false });
      else if (covered.branches !== undefined && covered.branches.taken < covered.branches.total) {
        untested.push({ file, line, branch: true });
      }
    }
  }
  return untested.length === 0 ? '' : `${uncoveredReason(untested)}\n`;
};

/**
 * What the shell prints after the run: `untestedChangedLines` of the change since `base`,
 * read through `git` and `readLcov`. A run that wrote no LCOV (ENOENT) has no lines to name; any
 * other failure is one line that says so, never a throw, since the exit code stays the run's.
 */
export const untestedReport = async ({
  base,
  root,
  git,
  readLcov,
}: {
  base: string;
  root: string;
  git: (args: string[]) => Promise<{ code: number | null; stdout: string; stderr: string }>;
  readLcov: () => Promise<string>;
}): Promise<string> => {
  try {
    // The options green's diff pins (readDiff, src/checks/step-commits.ts), so the clone's git
    // configuration (a mnemonic prefix, an external diff, a `-diff` attribute) cannot change what is read.
    const diff = await git([
      '-c',
      'core.quotePath=false',
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--text',
      '--no-renames',
      '--unified=0',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      base,
      '--',
    ]);
    if (diff.code !== 0) throw new Error(`git diff failed: ${diff.stderr}`);
    const lcov = await readLcov().catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    // No file is no run: an empty file is one that reached no test.
    if (lcov === undefined) return '';
    return untestedChangedLines({ lcov, diff: diff.stdout, root });
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    // One line: \s holds every line break, U+2028 and U+2029 included.
    return `The changed lines no test ran could not be read: ${why.trim().split(/\s+/).join(' ')}\n`;
  }
};
