// The events of a batch whose Brett step ran again after a Taster's round (ADR 0441), as the tests of
// the round's reading build them: an attempt's ref and worktree, and an attempt that ran.

import type { AttemptRef } from '../../src/engine/attempt-key.ts';
import type { Event, MutantRecord } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { eventBuilders } from './events.ts';

export const DEADLINE_AT = '2026-11-03T12:20:00.000Z';

/** Attempt `attempt` of `stepId` of batch 12-1. */
export const attemptAt = (stepId: string, attempt: number): AttemptRef => ({
  batchId: '12-1',
  stepId,
  attempt,
});

/** The worktree of `stepId`'s attempt, at `commit`. */
export const worktreeAt = (stepId: string, commit: string) => ({
  repo: 'acme/api',
  path: `/work/${stepId}`,
  branch: `foedrum/12-1/${stepId}`,
  commit,
});

/**
 * An attempt of `stepId` that ran, in a worktree at `commit` when given, and ended `outcome` (not
 * ended with `open`). A Brett attempt's `mutants` are its records, default none.
 */
export const ran = (
  stepId: string,
  attempt: number,
  outcome: StepOutcome,
  options: {
    commit?: string;
    route?: 'findings' | 'failed';
    from?: string;
    open?: true;
    mutants?: MutantRecord[];
  } = {},
): Event[] => {
  const { commit, route, from, open, mutants = [] } = options;
  return [
    eventBuilders['step.scheduled']({
      ...attemptAt(stepId, attempt),
      deadlineAt: DEADLINE_AT,
      ...(route === undefined || from === undefined ? {} : { route: { from, why: route } }),
    }),
    eventBuilders['step.started']({
      ...attemptAt(stepId, attempt),
      ...(commit === undefined ? {} : { worktree: worktreeAt(stepId, commit) }),
    }),
    ...(open === true
      ? []
      : [
          eventBuilders['step.finished']({
            ...attemptAt(stepId, attempt),
            outcome,
            ...(stepId === 'brett' && mutants.length > 0 ? { mutants } : {}),
          }),
        ]),
  ];
};
