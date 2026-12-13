// The events of a batch a person rewinds, for tests that fold it.

import assert from 'node:assert/strict';
import { type Batch, fold } from '../../src/engine/fold.ts';
import type { Event, ScheduleRoute } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';

export const deadlineAt = '2026-10-22T13:00:00.000Z';

/** The batch 12-1, ordered and given the nip recipe. */
export const orderedEvents: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe: 'nip', reason: 'label' }),
];

/**
 * An attempt of `stepId` that ends as `outcome`, scheduled as a retry or an answer when it is, and
 * under `route` when it has one.
 */
export const attemptOf = (
  stepId: string,
  number: number,
  how: { retry?: true; answered?: true; route?: ScheduleRoute } = {},
  outcome: Extract<Event, { type: 'step.finished' }>['outcome'] = {
    kind: 'succeeded',
    output: null,
  },
): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt: number };
  return [
    eventBuilders['step.scheduled']({ ...ref, deadlineAt, ...how }),
    eventBuilders['step.started'](ref),
    eventBuilders['step.finished']({ ...ref, outcome }),
  ];
};

/**
 * A person's rewind of 12-1 to `stepId`, with its note when it has one, putting acme/api at `commit`:
 * by default at 'a' × 40.
 */
export const rewoundTo = (stepId: string, note?: string, commit = 'a'.repeat(40)): Event =>
  eventBuilders['batch.rewound']({
    batchId: '12-1',
    toStepId: stepId,
    by: 'octocat',
    via: 'terminal',
    shas: { 'acme/api': commit },
    ...(note === undefined ? {} : { note }),
  });

/** The batch 12-1 after `events`, which follow its order. */
export const batchOf = (events: readonly Event[]): Batch => {
  const batch = fold([...orderedEvents, ...events]).batches.get('12-1');
  assert.ok(batch !== undefined);
  return batch;
};
