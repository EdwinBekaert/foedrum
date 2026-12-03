// What `node scripts/test-changed.ts --base <commit>` runs: the test files the change since the
// commit reaches, with a TAP report and LCOV in .foedrum/tmp. The shell (scripts/test-changed.ts)
// finds the change, writes the reports and starts node (ADR 0021).

import type { Affected } from '../affected-tests/core.ts';

/**
 * Node's arguments for the tests to run; or no tests to run, with the empty passing TAP report
 * and the empty LCOV the shell writes in their place, and the line that says so.
 */
export type TestChangedPlan =
  | { kind: 'run'; args: string[] }
  | { kind: 'empty'; tap: string; lcov: string; says: string };

/**
 * The plan for the change since `--base`, a full commit id, which `affected` reads; it throws,
 * before reading anything, when `--base` is missing or is not a full commit id.
 */
export const planTestChanged = async (
  _argv: string[],
  _affected: (base: string) => Promise<Affected>,
): Promise<TestChangedPlan> => {
  throw new Error('not implemented');
};
