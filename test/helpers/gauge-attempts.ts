// The events of a batch's Gauger rounds that started in a worktree, for tests of the red proof.

import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { eventBuilders } from './events.ts';
import { attemptOf } from './rewind-events.ts';

/** The tip attempt `attempt` records when it succeeds: a sha unlike any start commit. */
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
  return [
    eventBuilders['step.scheduled']({
      ...ref,
      deadlineAt: '2026-10-18T12:30:00.000Z',
      ...(route === undefined ? {} : { route }),
    }),
    eventBuilders['step.started']({
      ...ref,
      worktree: {
        repo: 'acme/api',
        path: `/work/acme.api/attempts/12-1/${stepId}/${attempt}`,
        branch: `foedrum/12-1/${stepId}/${attempt}`,
        commit,
      },
    }),
    eventBuilders['step.finished']({
      ...ref,
      outcome: { kind: 'succeeded', output },
      tip: tipOf(attempt),
    }),
  ];
};

/** Attempt `attempt` of the Gauger, scheduled as a retry of the attempt before it. */
export const retryStartedAt = (attempt: number, commit: string): Event[] =>
  attemptStartedAt('gauge', attempt, commit).map((event) =>
    event.type === 'step.scheduled' ? { ...event, retry: true } : event,
  );

/**
 * Attempt `attempt` of the Gauger, which the `why` route of step `from` sent back, started in a
 * worktree at `commit`.
 */
export const gaugeSentBack = (
  attempt: number,
  from: string,
  why: 'findings' | 'failed',
  commit: string,
): Event[] => attemptStartedAt('gauge', attempt, commit, { route: { from, why } });

/** Attempt `attempt` of the red step, which failed with `reason`: it refused the round before it. */
export const redFailedAt = (attempt: number, reason: string): Event[] =>
  attemptOf('red', attempt, {}, { kind: 'failed', retryable: false, reason });
