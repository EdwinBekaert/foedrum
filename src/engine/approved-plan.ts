// What an attempt succeeded with, and the plan an approval signed off. The fold reads this module,
// so it loads nothing that loads the fold.

import { type PlanReport, planOf } from '../schemas/plan.ts';
import type { Batch } from './fold.ts';

/** What attempt `attempt` of `stepId` succeeded with, or `undefined` when it did not. */
export const outputOf = (
  batch: Batch | undefined,
  { stepId, attempt }: { stepId: string; attempt: number },
): unknown => {
  const ran = batch?.steps.get(stepId)?.attempts.get(attempt);
  return ran?.phase === 'finished' && ran.outcome.kind === 'succeeded'
    ? ran.outcome.output
    : undefined;
};

/**
 * The plan an approval signed off: the out doc of the attempt it names, whose digest the guard
 * checked at approve; undefined for a batch without an approval.
 */
export const approvedPlan = (
  batch: Batch,
): { stepId: string; attempt: number; plan: PlanReport } | undefined => {
  const { approval } = batch;
  if (approval === undefined) return undefined;
  const { stepId, attempt } = approval;
  const plan = planOf(outputOf(batch, approval));
  return plan === undefined ? undefined : { stepId, attempt, plan };
};
