// A pilot's scope that waits for its review: the batch is Stuck as `plan_review`, as for a plan, and
// these say which of the two it is and what a person reads of the scope
// (docs/design/recipes/out-doc.md). Pure.

import type { IsCommit } from '../formats/secrets.ts';
import type { StuckReason } from '../schemas/events.ts';
import { scopeOf } from '../schemas/pilot-scope.ts';
import type { AttemptRef } from './attempt-key.ts';
import type { Batch } from './fold.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { plainWhole } from './plain-within.ts';

/** The points of the scope attempt `attempt` of `stepId` wrote; undefined when it wrote none. */
export const scopeAt = (batch: Batch, { stepId, attempt }: Omit<AttemptRef, 'batchId'>) => {
  const ran = batch.steps.get(stepId)?.attempts.get(attempt);
  return ran?.phase === 'finished' && ran.outcome.kind === 'succeeded'
    ? scopeOf(ran.outcome.output)
    : undefined;
};

/**
 * Whether `reason` is the review of a pilot's scope. A stop of another kind may name the scope's
 * attempt too, so its kind is read as well. Without a `batch` there is no scope to find.
 */
export const atScope = (reason: StuckReason, batch: Batch | undefined): boolean =>
  batch !== undefined && reason.kind === 'plan_review' && scopeAt(batch, reason) !== undefined;

/** What a `plan_review` stop on attempt `ref` asks a person to review, as its lines name it. */
export const reviewedAt = (batch: Batch, ref: Omit<AttemptRef, 'batchId'>): 'plan' | 'scope' =>
  scopeAt(batch, ref) === undefined ? 'plan' : 'scope';

/**
 * The points of the scope `batch` waits with a review of, a line each; none for any other batch.
 * Each is whole, since approve signs off all of the scope, and each field is read for a secret on
 * its own, so one that looks like one hides nothing else.
 */
export const scopeLines = (batch: Batch, isCommit: IsCommit): string[] => {
  const { lane } = batch;
  if (lane.kind !== 'stuck' || lane.reason.kind !== 'plan_review') return [];
  const { stepId } = lane.reason;
  const shown = (text: string): string => plainWhole(withoutSecrets(text, stepId, isCommit));
  return (scopeAt(batch, lane.reason) ?? []).map(
    ({ number, text, tokenHint }) => `${number}. ${shown(text)} (tokens: ${shown(tokenHint)})`,
  );
};
