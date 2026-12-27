// What an attempt succeeded with, and what is read from that: the plan an approval signed off and
// the pull requests of a learning batch. The fold reads this module, so it loads nothing that loads
// the fold.

import { PullRequestUrl } from '../schemas/events.ts';
import { type PlanReport, planOf } from '../schemas/plan.ts';
import { z } from '../schemas/zod.ts';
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

const LearnedPullRequests = z.object({ pullRequests: z.array(PullRequestUrl) });

/** The pull requests the writeLearnings step opened, as its output lists them. */
export const learnedPullRequests = (batch: Batch): string[] =>
  [...batch.steps].flatMap(([stepId, { attempts }]) => {
    // The map holds a step's attempts in the order they were scheduled.
    const succeeded = [...attempts.keys()].flatMap(
      (attempt) => outputOf(batch, { stepId, attempt }) ?? [],
    );
    const read = LearnedPullRequests.safeParse(succeeded.at(-1));
    return read.success ? read.data.pullRequests : [];
  });

/**
 * The pull requests a batch on tap follows to their end: its lane's, or for a learning batch, which
 * goes on tap with none, those its write step opened.
 */
export const followedPullRequests = (batch: Batch): readonly string[] => {
  const { lane } = batch;
  if (lane.kind !== 'on_tap') return [];
  return lane.pullRequests.length > 0 ? lane.pullRequests : learnedPullRequests(batch);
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
