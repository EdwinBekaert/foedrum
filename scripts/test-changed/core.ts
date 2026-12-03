// What `node scripts/test-changed.ts --base <commit>` runs: the test files the change since the
// commit reaches, with a TAP report and LCOV in .foedrum/tmp. The shell (scripts/test-changed.ts)
// finds the change, writes the reports and starts node (ADR 0021).

import { parseArgs } from 'node:util';
import type { Affected } from '../affected-tests/core.ts';
import { FULL_COMMIT_ID, TEST_COMMAND, TEST_GLOB } from '../check.ts';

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
  affected: (base: string) => Promise<Affected>,
): Promise<TestChangedPlan> => {
  const { base } = parseArgs({ args: argv, options: { base: { type: 'string' } } }).values;
  if (base === undefined) throw new Error('--base <commit> is needed');
  // git would read anything else as a revision or an option.
  if (!FULL_COMMIT_ID.test(base)) {
    throw new Error(`--base must be a full commit id, not ${JSON.stringify(base)}`);
  }
  const reached = await affected(base);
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
