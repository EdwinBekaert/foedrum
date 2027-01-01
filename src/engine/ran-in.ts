// The worktree an attempt ran in, read from the folded state alone: its own, the one its session
// took over, or the one of the session it resumes. Apart from session-resume, whose reads of the
// brewer runner would loop back to the learning list.

import type { WorktreeRef } from '../schemas/events.ts';
import type { Attempt, Step } from './fold.ts';

/** The worktree attempt `n` of `step` was given, if it was given one. */
const givenTo = (step: Step, n: number): { attempt: number; worktree: WorktreeRef } | undefined => {
  const attempt = step.attempts.get(n);
  return attempt === undefined || attempt.phase === 'scheduled' || attempt.worktree === undefined
    ? undefined
    : { attempt: n, worktree: attempt.worktree };
};

/**
 * The attempt of `step` that made the worktree session `id` runs in, and that worktree: the one
 * an attempt with that session id was given, or took over from an earlier session. A resumed
 * session keeps its id, and only the attempt that started it names either.
 */
export function worktreeOf(
  step: Step,
  id: string,
): { attempt: number; worktree: WorktreeRef } | undefined {
  for (const attempt of step.attempts.values()) {
    if (attempt.phase === 'scheduled' || attempt.session?.id !== id) continue;
    const found = givenTo(step, attempt.session.workingCopyOf ?? attempt.attempt);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * The worktree `attempt` of `step` runs or ran in, and the attempt that made it: its own, the one
 * its session took over, or for a resumed attempt the one of the session it continues; none before
 * it started.
 */
export function ranIn(
  step: Step,
  attempt: Attempt,
): { attempt: number; worktree: WorktreeRef } | undefined {
  if (attempt.phase === 'scheduled') return undefined;
  const { worktree, session } = attempt;
  if (worktree !== undefined) return { attempt: attempt.attempt, worktree };
  if (session?.workingCopyOf !== undefined) return givenTo(step, session.workingCopyOf);
  return session?.resumes === undefined ? undefined : worktreeOf(step, session.resumes);
}

/** Whether `attempt` of `step` ended with a commit of its own: a tip past where it started. */
export const committed = (step: Step, attempt: Attempt): boolean =>
  attempt.phase === 'finished' &&
  attempt.tip !== undefined &&
  attempt.tip !== ranIn(step, attempt)?.worktree.commit;
