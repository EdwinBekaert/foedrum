import type { Attempt } from '../../src/engine/fold.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';

type Finished = Extract<Attempt, { phase: 'finished' }>;

/** How an attempt ends that could not reach GitHub while it started, for `reason`. */
export const unreachableOutcome = (
  reason = 'GitHub did not answer within 30000 ms',
): Extract<StepOutcome, { kind: 'failed' }> => ({
  kind: 'failed',
  retryable: true,
  reason,
  unreachable: true,
});

/** A finished attempt of a step that failed, retryable, for `reason`; `more` sets the rest of it. */
export const failedAttempt = (
  attempt: number,
  reason: string,
  more: Partial<Finished> = {},
): Finished => ({
  phase: 'finished',
  attempt,
  deadlineAt: '2026-11-29T21:00:00.000Z',
  startedAt: '2026-11-29T20:00:00.000Z',
  finishedAt: '2026-11-29T20:01:00.000Z',
  outcome: { kind: 'failed', retryable: true, reason },
  ...more,
});
