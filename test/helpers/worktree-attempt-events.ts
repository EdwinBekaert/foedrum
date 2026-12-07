// The events of an attempt that started in a worktree of a repository's clone, for tests that fold a
// batch whose steps read the commit or the branch the attempt started on.

import type { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { eventBuilders } from './events.ts';

/** The branch an attempt of `stepId` works on: the one its worktree is made on. */
export const attemptBranch = (stepId: string, attempt: number, batchId = '12-1'): string =>
  `foedrum/${batchId}/${stepId}/${attempt}`;

/**
 * Attempt `attempt` of step `stepId` of batch 12-1, scheduled and started in a worktree of
 * `acme/api` at `commit`, on the branch `attemptBranch` names, and finished as `outcome` when it
 * has one. A step that is not a brewer's records no tip.
 */
export const worktreeAttempt = (
  stepId: string,
  attempt: number,
  commit: string,
  outcome?: StepOutcome,
  {
    at = '2026-10-17T12:00:00.000Z',
    deadlineAt = '2026-10-17T12:30:00.000Z',
  }: { at?: string; deadlineAt?: string } = {},
): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
    eventBuilders['step.started']({
      ...ref,
      at,
      worktree: {
        repo: 'acme/api',
        path: `/work/acme.api/attempts/12-1/${stepId}/${attempt}`,
        branch: attemptBranch(stepId, attempt),
        commit,
      },
    }),
    ...(outcome === undefined ? [] : [eventBuilders['step.finished']({ ...ref, at, outcome })]),
  ];
};
