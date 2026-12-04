// The events of a step's attempts and a Taster's outcomes, for tests that fold a batch's steps by hand.

import type { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';

const at = '2026-10-15T12:00:00.000Z';
const earlier = '2026-10-15T11:00:00.000Z';

/** A finding of a Taster's out doc. */
export type TasterFinding = {
  file: string;
  line: number;
  severity: string;
  why: string;
  introduced: boolean;
};

/** A minor finding the change introduced. */
export const minorFinding: TasterFinding = {
  file: 'src/wait.ts',
  line: 3,
  severity: 'minor',
  why: 'a nit',
  introduced: true,
};

/** `step.scheduled` of attempt `attempt` of `stepId` in batch `b1`, due at `deadlineAt`. */
export const scheduledEvent = (stepId: string, attempt = 1, deadlineAt = earlier) =>
  ({ type: 'step.scheduled', batchId: 'b1', stepId, attempt, deadlineAt }) as const;

export const startedEvent = (stepId: string, attempt = 1): Event => ({
  type: 'step.started',
  at,
  batchId: 'b1',
  stepId,
  attempt,
});

export const finishedEvent = (stepId: string, outcome: StepOutcome, attempt = 1): Event => ({
  type: 'step.finished',
  at,
  batchId: 'b1',
  stepId,
  attempt,
  outcome,
});

/** A Taster's `done` that approves, with `findings`. */
export const approvalOutcome = (findings: TasterFinding[]): StepOutcome => ({
  kind: 'succeeded',
  output: { status: 'done', summary: 'Approve', assumptions: [], verdict: 'approve', findings },
});

/** A Taster's attempt blocked by findings, as it asks for changes. */
export const asksChangesOutcome = {
  kind: 'failed',
  retryable: false,
  reason: 'blocked (findings): the Taster asks for changes: a missing deadline',
} as const;
