// The worktree an attempt ran in, read from the folded state alone: its own, or the one of the
// session it resumes. Apart from session-resume, whose reads of the brewer runner would loop back
// to the learning list.

import type { WorktreeRef } from '../schemas/events.ts';
import type { Attempt, Step } from './fold.ts';

/**
 * The attempt of `step` that made the worktree session `id` runs in, and that worktree: the one
 * of the attempts with that session id that recorded a worktree. A resumed session keeps its id,
 * and only the attempt that started it had a worktree of its own.
 */
export function worktreeOf(
  step: Step,
  id: string,
): { attempt: number; worktree: WorktreeRef } | undefined {
  for (const attempt of step.attempts.values()) {
    if (attempt.phase === 'scheduled' || attempt.session?.id !== id) continue;
    const { worktree } = attempt;
    if (worktree !== undefined) return { attempt: attempt.attempt, worktree };
  }
  return undefined;
}

/**
 * The worktree `attempt` of `step` runs or ran in, and the attempt that made it: its own, or for a
 * resumed attempt the one whose session it continues; none before it started.
 */
export function ranIn(
  step: Step,
  attempt: Attempt,
): { attempt: number; worktree: WorktreeRef } | undefined {
  if (attempt.phase === 'scheduled') return undefined;
  const { worktree, session } = attempt;
  if (worktree !== undefined) return { attempt: attempt.attempt, worktree };
  return session?.resumes === undefined ? undefined : worktreeOf(step, session.resumes);
}

/** Whether `attempt` of `step` ended with a commit of its own: a tip past where it started. */
export const committed = (step: Step, attempt: Attempt): boolean =>
  attempt.phase === 'finished' &&
  attempt.tip !== undefined &&
  attempt.tip !== ranIn(step, attempt)?.worktree.commit;
