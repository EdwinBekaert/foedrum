// The cap on check steps that run at once (ADR 0526), from the folded state.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkSlots, runningChecks, waitsForSlot } from '../../src/engine/check-slots.ts';
import { fold } from '../../src/engine/fold.ts';
import { checkRecipes, stepBatch } from '../helpers/check-batches.ts';

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 3, 12, minute)).toISOString();
const green = (batchId: string) => ({ batchId, stepId: 'green', attempt: 1 });

describe('check slots', () => {
  it('has none without a cap', () => {
    assert.equal(checkSlots(checkRecipes, undefined), undefined);
  });

  it('counts the started check attempts across batches, and no brewer step or scheduled check', () => {
    const slots = checkSlots(checkRecipes, 2) ?? assert.fail('a cap of 2');
    const state = fold([
      ...stepBatch('b1', { deadlineAt: at(30), startedAt: at(0) }),
      ...stepBatch('b2', { recipe: 'planned', deadlineAt: at(30), startedAt: at(0) }),
      ...stepBatch('b3', { deadlineAt: at(31) }),
      ...stepBatch('b4', { deadlineAt: at(32), startedAt: at(1) }),
    ]);
    assert.equal(runningChecks(state, slots), 2);
  });

  it('counts a check by the recipe its attempt was scheduled under, after the batch chose another', () => {
    const slots = checkSlots(checkRecipes, 2) ?? assert.fail('a cap of 2');
    const state = fold([
      ...stepBatch('b1', { deadlineAt: at(30), startedAt: at(0) }),
      {
        type: 'batch.recipe_chosen',
        batchId: 'b1',
        recipe: 'planned',
        reason: 'label',
        source: 'label',
      },
    ]);
    assert.equal(runningChecks(state, slots), 1);
  });

  it('holds a scheduled check while the cap is full', () => {
    const slots = checkSlots(checkRecipes, 1) ?? assert.fail('a cap of 1');
    const state = fold([
      ...stepBatch('b1', { deadlineAt: at(30), startedAt: at(0) }),
      ...stepBatch('b2', { deadlineAt: at(31) }),
    ]);
    assert.equal(waitsForSlot(state, slots, green('b2')), true);
  });

  it('gives the free slots to the waiting checks with the earliest deadline, whatever the batch order', () => {
    const slots = checkSlots(checkRecipes, 2) ?? assert.fail('a cap of 2');
    const state = fold([
      ...stepBatch('b1', { deadlineAt: at(30), startedAt: at(0) }),
      ...stepBatch('b2', { deadlineAt: at(45) }),
      ...stepBatch('b3', { deadlineAt: at(40) }),
    ]);
    assert.equal(waitsForSlot(state, slots, green('b3')), false);
    assert.equal(waitsForSlot(state, slots, green('b2')), true);
  });

  it("gives no place among the waiting checks to a paused batch's check", () => {
    const slots = checkSlots(checkRecipes, 1) ?? assert.fail('a cap of 1');
    const state = fold([
      ...stepBatch('b1', { deadlineAt: at(30) }),
      { type: 'order.paused', order: { issue: 1 }, by: 'ann', via: 'terminal' },
      ...stepBatch('b2', { deadlineAt: at(45) }),
    ]);
    assert.equal(waitsForSlot(state, slots, green('b2')), false);
  });

  it('lets every check start while the slots outnumber them', () => {
    const slots = checkSlots(checkRecipes, 3) ?? assert.fail('a cap of 3');
    const state = fold([
      ...stepBatch('b1', { deadlineAt: at(30), startedAt: at(0) }),
      ...stepBatch('b2', { deadlineAt: at(45) }),
      ...stepBatch('b3', { deadlineAt: at(40) }),
    ]);
    assert.equal(waitsForSlot(state, slots, green('b2')), false);
    assert.equal(waitsForSlot(state, slots, green('b3')), false);
  });
});
