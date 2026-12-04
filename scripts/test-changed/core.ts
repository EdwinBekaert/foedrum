// What `node scripts/test-changed.ts --base <commit>` runs: the test files closest to the change
// since the commit (ADR 0540), with a TAP report and LCOV in .foedrum/tmp. The shell (scripts/test-changed.ts)
// finds the change, writes the reports and starts node (ADR 0021).

import { parseArgs } from 'node:util';
import type { Affected, Reach } from '../affected-tests/core.ts';
import { assertFullCommitId, TEST_COMMAND, TEST_GLOB } from '../check.ts';

/**
 * Node's arguments for the tests to run; or no tests to run, with the empty passing TAP report
 * and the empty LCOV the shell writes in their place, and the line that says so.
 */
export type TestChangedPlan =
  | { kind: 'run'; args: string[] }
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

/**
 * The plan for the change since `--base`, a full commit id, which `affected` reads; it throws,
 * before reading anything, when `--base` is missing or is not a full commit id.
 */
export const planTestChanged = async (
  argv: string[],
  affected: (base: string, reach: Reach) => Promise<Affected>,
): Promise<TestChangedPlan> => {
  const { base } = parseArgs({ args: argv, options: { base: { type: 'string' } } }).values;
  if (base === undefined) throw new Error('--base <commit> is needed');
  assertFullCommitId(base);
  // The test files closest to the change; the pull request's checks run every one (ADR 0540).
  const reached = await affected(base, 'direct');
  if (reached.kind === 'all') return { kind: 'run', args: [...OPTIONS, TEST_GLOB] };
  if (reached.files.length === 0) {
    return {
      kind: 'empty',
      tap: 'TAP version 13\n1..0\n# tests 0\n# pass 0\n# fail 0\n',
      lcov: '',
      says: 'No test file reached by the change: no tests run.\n',
    };
  }
  return { kind: 'run', args: [...OPTIONS, ...reached.files] };
};

/**
 * What the shell prints after the run: the lines the change added that the run's LCOV shows no test
 * ran, a branch not taken included, worded as green's uncovered-line check words them; nothing
 * when none. `diff` is `git diff --no-color --no-renames --unified=0` since `--base`, and `root` the
 * checkout the LCOV's paths are read against.
 */
export const untestedChangedLines = (_input: {
  lcov: string;
  diff: string;
  root: string;
}): string => {
  throw new Error('not implemented');
};
