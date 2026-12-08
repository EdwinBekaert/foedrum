// A Taster's findings and outcomes, for tests that fold a batch's steps by hand.

import type { StepOutcome } from '../../src/schemas/step-outcome.ts';

/** A finding of a Taster's out doc. */
export type TasterFinding = {
  file: string;
  line: number;
  severity: string;
  why: string;
  introduced: boolean;
  confidence: number;
};

/** A minor finding the change introduced. */
export const minorFinding: TasterFinding = {
  file: 'src/wait.ts',
  line: 3,
  severity: 'minor',
  why: 'a nit',
  introduced: true,
  confidence: 0.5,
};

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
