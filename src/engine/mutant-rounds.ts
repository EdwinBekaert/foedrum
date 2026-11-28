// The round a Brett attempt after a Taster's round tests (ADR 0441): the change since the commit the
// Brett attempt before it tested, and the verdicts that attempt recorded, which a line the round
// left keeps.

import type { MutantRecord } from '../schemas/events.ts';
import type { AttemptRef } from './attempt-key.ts';
import type { State } from './fold.ts';
import { reviewed } from './lens-rounds.ts';
import { ranIn } from './session-resume.ts';

/** The Brett attempt before a later round: where it tested, and what it found. */
export interface MutantRound {
  /** Its attempt number: the round that decides each verdict it recorded. */
  attempt: number;
  repo: string;
  commit: string;
  mutants: readonly MutantRecord[];
}

/**
 * The Brett attempt before `ref` when a Taster's round lies between the two on the batch's path:
 * the latest earlier attempt of the step, when it succeeded, with the commit it tested. An attempt
 * the Gauger's round follows (a route from the step itself) or a first one has none: it tests the
 * whole change.
 */
export function mutantRoundBefore(state: State, ref: AttemptRef): MutantRound | undefined {
  const batch = state.batches.get(ref.batchId);
  const path = batch?.path ?? [];
  const here = path.findIndex(
    ({ stepId, attempt }) => stepId === ref.stepId && attempt === ref.attempt,
  );
  const before = path.slice(0, here).findLastIndex(({ stepId }) => stepId === ref.stepId);
  const step = batch?.steps.get(ref.stepId);
  const entry = path[before];
  const earlier = entry === undefined ? undefined : step?.attempts.get(entry.attempt);
  if (
    here < 0 ||
    step === undefined ||
    earlier?.phase !== 'finished' ||
    earlier.outcome.kind !== 'succeeded'
  ) {
    return undefined;
  }
  // A step the batch came back from for findings, other than Brett's own, that had reviewed (ADR 0196).
  const tasted = path.slice(before + 1, here).some(({ stepId, attempt }, index) => {
    const route = batch?.steps.get(stepId)?.attempts.get(attempt)?.route;
    if (route?.why !== 'findings' || route.from === ref.stepId) return false;
    const at = path.slice(0, before + 1 + index).findLast((each) => each.stepId === route.from);
    const review =
      at === undefined ? undefined : batch?.steps.get(at.stepId)?.attempts.get(at.attempt);
    return review?.phase === 'finished' && reviewed(review.outcome);
  });
  const ran = ranIn(step, earlier);
  if (!tasted || ran === undefined) return undefined;
  const { repo, commit } = ran.worktree;
  return { attempt: earlier.attempt, repo, commit, mutants: earlier.mutants ?? [] };
}
