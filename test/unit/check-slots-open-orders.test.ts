// The cap on check steps and the open-order limit: an order that waits for an open-order slot
// holds no place among the checks that wait.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkSlots, queuedForSlot, waitsForSlot } from '../../src/engine/check-slots.ts';
import { fold } from '../../src/engine/fold.ts';
import { checkRecipes, stepBatch } from '../helpers/check-batches.ts';
import { eventBuilders } from '../helpers/events.ts';

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 3, 12, minute)).toISOString();
const green = (batchId: string) => ({ batchId, stepId: 'green', attempt: 1 });

/**
 * Order #1 paused and continued while #2 holds the one slot, so #1 waits for it; the check of #1
 * is due before that of #2.
 */
const waitingFirst = () =>
  fold([
    ...stepBatch('b1', { deadlineAt: at(30) }),
    eventBuilders['order.paused']({ order: { issue: 1 }, by: 'ann', via: 'terminal' }),
    ...stepBatch('b2', { deadlineAt: at(45) }),
    eventBuilders['order.continued']({ order: { issue: 1 }, by: 'ann', via: 'terminal' }),
  ]);

describe('check slots under the open-order limit', () => {
  it("gives no place among the waiting checks to the check of an order that waits for a slot, and lets another's start", () => {
    const slots = checkSlots(checkRecipes, 1, 1) ?? assert.fail('a cap of 1');
    const state = waitingFirst();
    assert.equal(queuedForSlot(state, slots, green('b1')), false);
    assert.equal(waitsForSlot(state, slots, green('b2')), false);
  });

  it('keeps that check ahead of the other while the order has a slot', () => {
    const slots = checkSlots(checkRecipes, 1, 2) ?? assert.fail('a cap of 1');
    const state = waitingFirst();
    assert.equal(queuedForSlot(state, slots, green('b1')), true);
    assert.equal(waitsForSlot(state, slots, green('b2')), true);
  });
});
