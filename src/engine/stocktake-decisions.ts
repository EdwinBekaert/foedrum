// What the walk-through of a stocktake is given and decides on: the open findings, worst first, as
// the engineer is shown them. Not built yet.

import type { ReportFinding } from './stocktake.ts';

/**
 * The findings of `findings` that are still open, neither refuted nor found fixed, worst first: a
 * blocker before a major before a minor, the surest first among those of a severity. Not built yet.
 */
export const openWorstFirst = (_findings: readonly ReportFinding[]): ReportFinding[] => {
  throw new Error('not implemented');
};

/**
 * One numbered line per open finding, worst first, from 1: the number is how a decision names the
 * finding. Not built yet.
 */
export const walkThroughText = (_findings: readonly ReportFinding[]): string => {
  throw new Error('not implemented');
};
