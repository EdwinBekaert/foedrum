// mergeRouteOf for an attempt of a step the batch never scheduled names no route. Pure.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeRouteOf } from '../../src/engine/base-merge.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { scheduledAttempt } from '../helpers/commit-round-events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';

describe('mergeRouteOf: an attempt of a step the batch never scheduled (#1626)', () => {
  const events: Event[] = [
    eventBuilders['batch.ordered']({
      batchId: 'b1',
      order: { issue: 1 },
      routeBy: '2026-12-31T00:00:00.000Z',
    }),
    recipeChosenBy.label({ batchId: 'b1', recipe: 'nip', reason: 'label' }),
    scheduledAttempt('gauge', 2, { from: 'green', why: 'failed' }),
  ];

  it('names no route for it, though another step of the batch has a failed route', () => {
    const batch = fold(events).batches.get('b1');
    assert.ok(batch);
    assert.deepEqual(mergeRouteOf(batch, { batchId: 'b1', stepId: 'gauge', attempt: 2 }), {
      from: 'green',
      why: 'failed',
    });
    assert.equal(mergeRouteOf(batch, { batchId: 'b1', stepId: 'missing', attempt: 2 }), undefined);
  });
});
