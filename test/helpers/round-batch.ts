// The batch `b1` of the deep-brew recipe, for tests that fold the attempts of a round, and the clock
// that puts those attempts in the order they happened.

import assert from 'node:assert/strict';
import { type Batch, fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';

/** The batch `b1` of `events`, after its order and its recipe choice. */
export const roundBatchOf = (events: Event[]): Batch => {
  const batch = fold([
    eventBuilders['batch.ordered']({
      batchId: 'b1',
      order: { issue: 100 },
      routeBy: '2026-12-31T00:00:00.000Z',
    }),
    recipeChosenBy.label({
      batchId: 'b1',
      recipe: 'deep-brew',
      reason: 'a shared path',
      source: 'label',
    }),
    ...events,
  ]).batches.get('b1');
  assert.ok(batch !== undefined);
  return batch;
};

/**
 * `events` with each start and end stamped a minute after the one before it, in the order given, as
 * a run's events are; the builders give every one the same time.
 */
export const inOrder = (events: Event[]): Event[] =>
  events.map((event, index) =>
    'at' in event
      ? { ...event, at: `2026-10-15T12:${String(index + 1).padStart(2, '0')}:00.000Z` }
      : event,
  );
