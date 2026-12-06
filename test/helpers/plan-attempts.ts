// Attempts of the step `plan` of batch `b1`, scheduled as a test says and started in a session of
// their own, for tests that fold a round's events one by one (ADR 0117, ADR 0534).

import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { firstHead } from './open-pull-request.ts';
import { claude, id } from './session-events.ts';

const at = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-10-15T13:00:00.000Z';

/** Attempt `n` of `plan`, scheduled as `how` says and started in a session that resumes `resumes`. */
export const running = (
  n: number,
  how: { route?: ScheduleRoute; retry?: true; answered?: true } = {},
  resumes?: number,
): Event[] => [
  { type: 'step.scheduled', batchId: 'b1', stepId: 'plan', attempt: n, deadlineAt, ...how },
  {
    type: 'step.started',
    at,
    batchId: 'b1',
    stepId: 'plan',
    attempt: n,
    session: {
      id: id(n),
      ...(resumes === undefined ? {} : { resumes: id(resumes) }),
      worktree: `work/b1/plan/${n}`,
    },
    worktree: {
      repo: 'acme/api',
      path: `work/b1/plan/${n}`,
      branch: `foedrum/b1/plan/${n}`,
      commit: firstHead,
    },
  },
];

/** The end of attempt `n` of `plan` with `outcome`. */
export const ended = (n: number, outcome: StepOutcome): Event => ({
  type: 'step.finished',
  at,
  batchId: 'b1',
  stepId: 'plan',
  attempt: n,
  outcome,
  claude,
});
