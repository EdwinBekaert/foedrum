// The events of a batch's Gauger rounds that started in a worktree, for tests of the red proof.

import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';

/** The tip attempt `attempt` records when it succeeds (ADR 0478): a sha unlike any start commit. */
export const tipOf = (attempt: number): string => String(attempt).repeat(40);

/**
 * Attempt `attempt` of step `stepId` of batch 12-1, which started in a worktree at `commit`, was
 * scheduled under `route` when it has one, and succeeded with `output` at the tip `tipOf` names.
 */
export const attemptStartedAt = (
  stepId: string,
  attempt: number,
  commit: string,
  {
    route,
    output = null,
  }: { route?: ScheduleRoute; output?: Extract<StepOutcome, { kind: 'succeeded' }>['output'] } = {},
): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt };
  const at = '2026-10-15T12:00:00.000Z';
  return [
    {
      type: 'step.scheduled',
      ...ref,
      deadlineAt: '2026-10-18T12:30:00.000Z',
      ...(route === undefined ? {} : { route }),
    },
    {
      type: 'step.started',
      at,
      ...ref,
      worktree: {
        repo: 'acme/api',
        path: `/work/acme.api/attempts/12-1/${stepId}/${attempt}`,
        branch: `foedrum/12-1/${stepId}/${attempt}`,
        commit,
      },
    },
    {
      type: 'step.finished',
      at,
      ...ref,
      outcome: { kind: 'succeeded', output },
      tip: tipOf(attempt),
    },
  ];
};
