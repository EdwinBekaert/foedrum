// What `foedrum status` and its watch board say of a check that waits for a slot under the
// Brewery's cap on check steps (ADR 0526). Pure: the events are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { boardRow, statusRow } from '../../src/cli/status.ts';
import { checkSlots } from '../../src/engine/check-slots.ts';
import { fold } from '../../src/engine/fold.ts';
import { checkRecipes, gatedBatch, stepBatch } from '../helpers/check-batches.ts';

const now = new Date('2026-12-03T12:00:00.000Z');
const later = '2026-12-03T13:00:00.000Z';
// b1's check runs; b2's waits for the one slot.
const state = fold([
  ...stepBatch('b1', { deadlineAt: later, startedAt: now.toISOString() }),
  ...stepBatch('b2', { deadlineAt: later }),
]);
const b2 = state.batches.get('b2') ?? assert.fail('b2 is ordered');
const waits = 'green #1 waits for a check slot (1 of 1 running)';

describe('a check that waits for a slot (ADR 0526)', () => {
  it('says so on its row of foedrum status, with how many of the slots run', () => {
    const row = statusRow(state, b2, new Map(), now, checkSlots(checkRecipes, 1));
    assert.match(row[3] ?? '', new RegExp(waits.replace(/[()#]/g, '\\$&')));
  });

  it('says so on its row of the watch board', () => {
    const { cells } = boardRow(state, b2, now, checkSlots(checkRecipes, 1));
    assert.equal(cells[1], waits);
  });

  it('says so on the row of a running batch whose check waits beside the step it runs', () => {
    const running = fold([
      ...stepBatch('b1', { deadlineAt: later, startedAt: now.toISOString() }),
      ...gatedBatch('b3', now.toISOString(), later),
    ]);
    const batch = running.batches.get('b3') ?? assert.fail('b3 is ordered');
    const row = statusRow(running, batch, new Map(), now, checkSlots(checkRecipes, 1));
    assert.ok((row[3] ?? '').includes(waits), row[3]);
  });

  it("says nothing of a slot for a paused batch's check, which its pause holds", () => {
    // b1's check takes the one slot, so b2's would wait were it not paused.
    const paused = fold([
      ...stepBatch('b1', { deadlineAt: later, startedAt: now.toISOString() }),
      ...stepBatch('b2', { deadlineAt: later }),
      { type: 'order.paused', order: { issue: 2 }, by: 'ann', via: 'terminal' },
    ]);
    const batch = paused.batches.get('b2') ?? assert.fail('b2 is ordered');
    const row = statusRow(paused, batch, new Map(), now, checkSlots(checkRecipes, 1));
    assert.match(row[3] ?? '', /paused by ann/);
    assert.doesNotMatch(row[3] ?? '', /check slot/);
  });

  it('says nothing of a slot when the check would start, though a cap is set', () => {
    // A brewing batch whose check has not started reads as ready (ADR 0429).
    const row = statusRow(state, b2, new Map(), now, checkSlots(checkRecipes, 2));
    assert.match(row[3] ?? '', /no step has started yet/);
    assert.doesNotMatch(row[3] ?? '', /check slot/);
  });
});
