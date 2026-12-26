// The cap on check steps that run at once, from the folded state.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type CheckSlots,
  checkSlots,
  mayStartTestRun,
  runningChecks,
  waitsForSlot,
} from '../../src/engine/check-slots.ts';
import { fold } from '../../src/engine/fold.ts';
import { checkRecipes, stepBatch } from '../helpers/check-batches.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';
import { assertAllAsked, type Lookup, recordedRecipes } from '../helpers/shelf.ts';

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

  it("asks for the recipe of a Brewery order's check with the one repository of its Brewery", () => {
    const lookups: Lookup[] = [];
    const recipes = recordedRecipes(checkRecipes, lookups);
    const only = [{ repo: 'acme/api' }];
    const slots =
      checkSlots(recipes, 1, undefined, undefined, undefined, only) ?? assert.fail('a cap of 1');
    const state = fold(stepBatch('b1', { deadlineAt: at(30), startedAt: at(0) }));
    assert.equal(runningChecks(state, slots), 1);
    assertAllAsked(lookups, { repo: 'acme/api' });
  });

  it('counts a check by the recipe its attempt was scheduled under, after the batch chose another', () => {
    const slots = checkSlots(checkRecipes, 2) ?? assert.fail('a cap of 2');
    const state = fold([
      ...stepBatch('b1', { deadlineAt: at(30), startedAt: at(0) }),
      recipeChosenBy.label({ recipe: 'planned', reason: 'label' }),
    ]);
    assert.equal(runningChecks(state, slots), 1);
  });

  it('counts each prove attempt of a step that takes a slot, as they run side by side (ADR 1192e)', () => {
    const slots = checkSlots(checkRecipes, 2, undefined, ({ attempt }) => attempt !== 3);
    assert.ok(slots);
    const prove = (attempt: number) => ({ batchId: 'b1', stepId: 'prove', attempt });
    const proof = (attempt: number) => [
      eventBuilders['step.scheduled']({ ...prove(attempt), deadlineAt: at(30) }),
      proofChosenEvent({
        ...prove(attempt),
        proposal: `rule-${attempt}`,
        source: { batch: '9-1', step: 'brett', attempt: 1 },
      }),
    ];
    const start = (attempt: number) =>
      eventBuilders['step.started']({ ...prove(attempt), at: at(0) });
    const ordered = [
      eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
      recipeChosenBy.label({ batchId: 'b1', recipe: 'planned', reason: 'label' }),
    ];
    const proofs = [...ordered, ...proof(1), ...proof(2), ...proof(3), ...proof(4)];
    const state = fold([...proofs, start(1), start(2), start(3)]);
    assert.equal(runningChecks(state, slots), 2);
    assert.equal(waitsForSlot(state, slots, prove(4)), true);
    assert.equal(waitsForSlot(fold([...proofs, start(1)]), slots, prove(2)), false);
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
      eventBuilders['order.paused']({ order: { issue: 1 }, by: 'ann' }),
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

describe("a brewer's own test run takes a check slot (ADR 1788)", () => {
  const running = fold(stepBatch('b1', { deadlineAt: at(30), startedAt: at(0) }));
  const idle = fold(stepBatch('b1', { deadlineAt: at(30) }));
  /** The slots of a cap of `cap`, with `testRuns` brewer test runs holding one. */
  const slotsOf = (cap: number, testRuns?: number): CheckSlots => {
    const slots = checkSlots(checkRecipes, cap) ?? assert.fail(`a cap of ${cap}`);
    return testRuns === undefined ? slots : { ...slots, testRuns };
  };

  it('waits while a check step holds the one slot of a cap of one', () => {
    assert.equal(mayStartTestRun(running, slotsOf(1)), false);
  });

  it('starts when no check step holds the one slot of a cap of one', () => {
    assert.equal(mayStartTestRun(idle, slotsOf(1)), true);
  });

  it('starts while a slot of a larger cap is free beside a running check step', () => {
    assert.equal(mayStartTestRun(running, slotsOf(2)), true);
  });

  it('waits while the check steps take every slot of a larger cap', () => {
    const state = fold([
      ...stepBatch('b1', { deadlineAt: at(30), startedAt: at(0) }),
      ...stepBatch('b2', { deadlineAt: at(30), startedAt: at(1) }),
    ]);
    assert.equal(mayStartTestRun(state, slotsOf(2)), false);
  });

  it("waits while another brewer's test run holds the one slot", () => {
    assert.equal(mayStartTestRun(idle, slotsOf(1, 1)), false);
  });

  it("starts beside another brewer's test run while a slot is free", () => {
    assert.equal(mayStartTestRun(idle, slotsOf(2, 1)), true);
  });

  it('waits when a check step and a test run together take the slots', () => {
    assert.equal(mayStartTestRun(running, slotsOf(2, 1)), false);
  });

  it('starts without a cap, whatever runs', () => {
    assert.equal(mayStartTestRun(running, undefined), true);
  });

  it('counts a test run among the running checks', () => {
    assert.equal(runningChecks(running, slotsOf(3, 2)), 3);
  });

  it('holds a scheduled check while a test run takes the one slot', () => {
    const state = fold(stepBatch('b2', { deadlineAt: at(31) }));
    assert.equal(waitsForSlot(state, slotsOf(1, 1), green('b2')), true);
  });

  it('lets a scheduled check start while a test run leaves a slot free', () => {
    const state = fold(stepBatch('b2', { deadlineAt: at(31) }));
    assert.equal(waitsForSlot(state, slotsOf(2, 1), green('b2')), false);
  });

  it('counts no test run when none holds a slot', () => {
    assert.equal(runningChecks(running, slotsOf(3, 0)), 1);
  });
});
