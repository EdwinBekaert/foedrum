// What the walk-through of a stocktake is given: the open findings, worst first, numbered as the
// engineer's decisions name them. docs/design/recipes/defaults.md owns the step.

import { findingLine, MAX_LIST_BYTES } from './recheck-input.ts';
import { type ReportFinding, stands, worstFirst } from './stocktake.ts';

/**
 * The most findings the walk-through lists, and so the most it decides: the rest stay open in the
 * findings file. Its lines are cut at `MAX_LIST_BYTES` too, since a model's text has no length.
 */
export const MOST_WALKED = 500;

/**
 * The findings of `findings` that are still open, neither refuted nor found fixed, worst first: a
 * blocker before a major before a minor, the surest first among those of a severity.
 */
export const openWorstFirst = (findings: readonly ReportFinding[]): ReportFinding[] =>
  findings.filter(stands).sort(worstFirst);

/**
 * The open findings the walk-through decides, worst first: at most `MOST_WALKED`, and as many as
 * their numbered lines hold in `MAX_LIST_BYTES`.
 */
export const walkedFindings = (findings: readonly ReportFinding[]): ReportFinding[] => {
  const walked: ReportFinding[] = [];
  let bytes = 0;
  for (const finding of openWorstFirst(findings)) {
    bytes += Buffer.byteLength(findingLine(finding, walked.length + 1), 'utf8') + 1;
    if (walked.length === MOST_WALKED || bytes > MAX_LIST_BYTES) break;
    walked.push(finding);
  }
  return walked;
};

/**
 * One numbered line per walked finding, from 1: the number is how a decision names the finding.
 * Says so when none is open, and how many open ones past the most it lists are left out.
 */
export const walkThroughText = (findings: readonly ReportFinding[]): string => {
  const open = findings.filter(stands).length;
  if (open === 0) return 'No finding is open: the stocktake left nothing to decide.';
  const walked = walkedFindings(findings);
  const more = open - walked.length;
  return [
    ...walked.map((finding, at) => findingLine(finding, at + 1)),
    ...(more > 0
      ? [`${more} more open findings, the least severe, are not listed: they need no decision.`]
      : []),
  ].join('\n');
};
