import type { Attempt } from '../../src/engine/fold.ts';

type Finished = Extract<Attempt, { phase: 'finished' }>;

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
