// Event builders for tests of a batch's stops and of how a person resolved them.

import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';

export const stopAt = '2026-10-15T12:00:00.000Z';

export const blocked = (summary: string): StuckReason => ({
  kind: 'blocked',
  stepId: 'implement',
  blockerKind: 'findings',
  summary,
});

export const deadline: StuckReason = {
  kind: 'deadline_passed',
  stepId: 'plan',
  deadlineAt: stopAt,
};

export const ordered = (batchId = 'b1'): Event =>
  eventBuilders['batch.ordered']({ batchId, order: { issue: 1 }, routeBy: stopAt });

export const stuck = (reason: StuckReason, batchId = 'b1'): Event =>
  eventBuilders['batch.stuck']({
    batchId,
    reason,
    options: ['retry', 'cancel'],
    remindAt: stopAt,
    at: stopAt,
  });

export const retried = (
  batchId = 'b1',
  by = 'ada',
  via: 'terminal' | 'comment' = 'terminal',
): Event => eventBuilders['batch.resumed']({ batchId, by, via, action: 'retry' });

export const rewoundTo = (stepId: string, batchId = 'b1', by = 'alice'): Event =>
  eventBuilders['batch.rewound']({ batchId, toStepId: stepId, by, via: 'terminal', shas: {} });

/** An attempt of `stepId` that ends as it worked (the default) or failed. */
export const ran = (
  stepId: string,
  attempt: number,
  {
    worked = true,
    retry,
    batchId = 'b1',
  }: { worked?: boolean; retry?: true; batchId?: string } = {},
): Event[] => {
  const ref = { batchId, stepId, attempt };
  return [
    eventBuilders['step.scheduled']({ ...ref, ...(retry ? { retry } : {}) }),
    eventBuilders['step.started'](ref),
    eventBuilders['step.finished']({
      ...ref,
      outcome: worked
        ? { kind: 'succeeded', output: null }
        : { kind: 'failed', retryable: false, reason: 'the tests fail' },
    }),
  ];
};
