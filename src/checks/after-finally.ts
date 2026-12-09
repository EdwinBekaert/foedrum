// The branch V8 adds after a `try` statement that never completes (ADR 1696): a coverage report's
// untaken branch on the `finally` line of a `try` whose every path returns or throws, which no test
// can take. Pure.

import type { CoverageReport } from '../formats/coverage-report.ts';

/**
 * `report` without that branch: a line that is the `finally` of a `try` statement whose try and
 * catch blocks every path end in return or throw counts its one unreachable branch as taken.
 * `sources` holds each file's text at the tip by its path in the report; a file it does not hold
 * is left as it is.
 */
export function withoutAfterFinally(
  _report: CoverageReport,
  _sources: ReadonlyMap<string, string>,
): CoverageReport {
  throw new Error('not implemented');
}
