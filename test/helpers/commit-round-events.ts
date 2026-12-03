// The events of attempts that carry a commit, for tests of the step after a round (ADR 0514): an
// attempt started in a worktree at a commit, and finished on a branch tip, with a check's readings
// when it is a check step. Batch `b1`.

import { join } from 'node:path';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';

const AT = '2026-10-15T12:00:00.000Z';
const DEADLINE = '2026-10-15T13:00:00.000Z';

export const roundRef = (stepId: string, attempt: number) => ({ batchId: 'b1', stepId, attempt });

/** The attempt of `stepId` scheduled, under `route` when given. */
export const scheduledAttempt = (
  stepId: string,
  attempt: number,
  route?: ScheduleRoute,
): Event => ({
  type: 'step.scheduled',
  ...roundRef(stepId, attempt),
  deadlineAt: DEADLINE,
  ...(route === undefined ? {} : { route }),
});

/** An attempt that started in a worktree at `commit`. */
export const startedAttempt = (stepId: string, attempt: number, commit: string): Event => ({
  type: 'step.started',
  at: AT,
  ...roundRef(stepId, attempt),
  worktree: {
    repo: 'acme/api',
    path: join('/work', `${stepId}-${attempt}`),
    branch: `foedrum/b1/${stepId}-${attempt}`,
    commit,
  },
});

const passingReading = {
  result: 'exited',
  check: 'test',
  command: 'npm test',
  durationMs: 1000,
  exitCode: 0,
  tail: '',
} as const;

/** An attempt that succeeded, on the branch tip `tip` when it is a brewer's, with readings when a check's. */
export const succeededAttempt = (
  stepId: string,
  attempt: number,
  tip?: string,
  readings = false,
): Event => ({
  type: 'step.finished',
  at: AT,
  ...roundRef(stepId, attempt),
  outcome: { kind: 'succeeded', output: null },
  ...(tip === undefined ? {} : { tip }),
  ...(readings ? { readings: [passingReading] } : {}),
});

/** A check attempt whose test line failed. */
export const failedCheckAttempt = (stepId: string, attempt: number): Event => ({
  type: 'step.finished',
  at: AT,
  ...roundRef(stepId, attempt),
  outcome: { kind: 'failed', retryable: false, reason: 'tests fail' },
  readings: [{ ...passingReading, exitCode: 1 }],
});

/** A Taster's attempt that ended blocked with findings. */
export const foundFindingsAttempt = (stepId: string, attempt: number): Event => ({
  type: 'step.finished',
  at: AT,
  ...roundRef(stepId, attempt),
  outcome: {
    kind: 'failed',
    retryable: false,
    reason: 'blocked (findings): a poll has no deadline',
  },
});
