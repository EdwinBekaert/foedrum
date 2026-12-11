// The `waits` record of a merged tree's check holds a queue place only while serve holds the
// Brewery (#1753, ADR 0539): the record a stopped serve left holds back no check of a `foedrum
// brew`. `starts` is what the reader of the slots asks of a driver: whether it would start the
// scheduled attempt, which for the merged tree's check only a serve does. The state is folded from
// events.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkSlots, mergedTreeRef, waitsForSlot } from '../../src/engine/check-slots.ts';
import { fold } from '../../src/engine/fold.ts';
import { checkRecipes, stepBatch } from '../helpers/check-batches.ts';
import { openedOnTap, slotRecord } from '../helpers/open-pull-request.ts';

const at = (minute: number): string => new Date(Date.UTC(2026, 11, 3, 12, minute)).toISOString();

describe('the check of a merged tree among the check slots, with and without a serve (#1753)', () => {
  // Two slots: a started check holds one, and a merged tree's check due before the brew's green waits
  // for the other.
  const slots = checkSlots(checkRecipes, 2) ?? assert.fail('a cap of 2');
  const state = fold([
    ...stepBatch('c1', { deadlineAt: at(120), startedAt: at(0) }),
    ...stepBatch('c2', { deadlineAt: at(45) }),
    ...openedOnTap('m1'),
    slotRecord('m1', 'waits', at(40)),
  ]);
  const green = { batchId: 'c2', stepId: 'green', attempt: 1 };

  it('holds no check of a brew back behind the waits record of a merged tree when no serve holds the Brewery', () => {
    const brewOnly = (ref: { batchId: string }) => ref.batchId === 'c2';
    assert.equal(brewOnly(mergedTreeRef('m1')), false, 'no driver would start the merged tree');
    assert.equal(waitsForSlot(state, slots, green, brewOnly), false);
  });

  it('holds the check of a brew back behind the waits record of a merged tree while serve holds the Brewery: regression test', () => {
    assert.equal(
      waitsForSlot(state, slots, green, () => true),
      true,
    );
  });
});
