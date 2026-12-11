// What `foedrum status` and its watch board say of a check that waits for a slot under the
// Brewery's cap on check steps. Pure: the events are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { boardRow, statusRow } from '../../src/cli/status.ts';
import { checkSlots } from '../../src/engine/check-slots.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import { checkRecipes, gatedBatch, stepBatch } from '../helpers/check-batches.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  firstHead,
  fixPullRequest,
  openedOnTap,
  slotRecord,
} from '../helpers/open-pull-request.ts';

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
      eventBuilders['order.paused']({ order: { issue: 2 }, by: 'ann', via: 'terminal' }),
    ]);
    const batch = paused.batches.get('b2') ?? assert.fail('b2 is ordered');
    const row = statusRow(paused, batch, new Map(), now, checkSlots(checkRecipes, 1));
    assert.match(row[3] ?? '', /paused by ann/);
    assert.doesNotMatch(row[3] ?? '', /check slot/);
  });

  it('says nothing of a slot when the check would start, though a cap is set', () => {
    // A brewing batch whose check has not started reads as ready.
    const row = statusRow(state, b2, new Map(), now, checkSlots(checkRecipes, 2));
    assert.match(row[3] ?? '', /green #1 is scheduled, not started yet/);
    assert.doesNotMatch(row[3] ?? '', /check slot/);
  });
});

describe("a brewer's test run counts beside the check steps (ADR 1788)", () => {
  // b2's check waits; no check step runs, but a brewer's test run holds the one slot.
  const scheduled = fold(stepBatch('b2', { deadlineAt: later }));
  const batch = scheduled.batches.get('b2') ?? assert.fail('b2 is ordered');
  const withRun = (cap: number, testRuns: number) => ({
    ...(checkSlots(checkRecipes, cap) ?? assert.fail(`a cap of ${cap}`)),
    testRuns,
  });

  it('holds a check on its row of foedrum status, with the run among those that run', () => {
    const row = statusRow(scheduled, batch, new Map(), now, withRun(1, 1));
    assert.ok((row[3] ?? '').includes(waits), row[3]);
  });

  it('holds a check on its row of the watch board, with the run among those that run', () => {
    const { cells } = boardRow(scheduled, batch, now, withRun(1, 1));
    assert.equal(cells[1], waits);
  });

  it('counts the run and a running check step together', () => {
    // b1's check and one test run take the two slots of two.
    const { cells } = boardRow(state, b2, now, withRun(2, 1));
    assert.equal(cells[1], 'green #1 waits for a check slot (2 of 2 running)');
  });

  it('says nothing of a slot when a slot is free beside the run', () => {
    const row = statusRow(scheduled, batch, new Map(), now, withRun(2, 1));
    assert.match(row[3] ?? '', /green #1 is scheduled, not started yet/);
    assert.doesNotMatch(row[3] ?? '', /check slot/);
  });
});

describe('the check of a merged tree that waits for a slot (ADR 0539)', () => {
  const second = 'https://github.com/acme/api/pull/13';
  const mergedWaits = (running: number, cap: number) =>
    `merged-tree check waits for a check slot (${running} of ${cap} running)`;
  /** A batch On tap whose merged-tree check waits, and a check step c1 that has started. */
  const waiting = () =>
    fold([
      ...stepBatch('c1', { deadlineAt: later, startedAt: now.toISOString() }),
      ...openedOnTap('m1'),
      slotRecord('m1', 'waits', later),
    ]);
  /** The row of `batchId` under a cap of `cap` check steps, none when `undefined`. */
  const rowOf = (from: State, batchId: string, cap: number | undefined): string[] =>
    statusRow(
      from,
      from.batches.get(batchId) ?? assert.fail(`${batchId} is ordered`),
      new Map(),
      now,
      checkSlots(checkRecipes, cap),
    );

  it('says so on the row of its batch in foedrum status, with how many of the slots run', () => {
    const row = rowOf(waiting(), 'm1', 1);
    assert.ok((row[3] ?? '').includes(mergedWaits(1, 1)), row[3]);
    assert.ok((row[3] ?? '').includes(fixPullRequest), row[3]);
  });

  it('says so on the row of its batch on the watch board', () => {
    const state = waiting();
    const batch = state.batches.get('m1') ?? assert.fail('m1 is ordered');
    const { cells, message } = boardRow(state, batch, now, checkSlots(checkRecipes, 1));
    const board = [...cells, message].join('; ');
    assert.ok(board.includes(mergedWaits(1, 1)), board);
  });

  it('counts the check of another merged tree that holds a slot among those that run', () => {
    // c1 and m2's check run, so the two slots of two are taken and m1's check waits.
    const state = fold([
      ...stepBatch('c1', { deadlineAt: later, startedAt: now.toISOString() }),
      ...openedOnTap('m2', 'ale', firstHead, second),
      slotRecord('m2', 'taken', later, second),
      ...openedOnTap('m1'),
      slotRecord('m1', 'waits', later),
    ]);
    const row = rowOf(state, 'm1', 2);
    assert.ok((row[3] ?? '').includes(mergedWaits(2, 2)), row[3]);
  });

  it('says nothing of a slot on the row of the batch whose check holds one', () => {
    const state = fold([...openedOnTap('m1'), slotRecord('m1', 'taken', later)]);
    const row = rowOf(state, 'm1', 1);
    assert.ok((row[3] ?? '').includes(fixPullRequest), row[3]);
    assert.doesNotMatch(row[3] ?? '', /check slot/);
  });

  it('says nothing of a slot when a slot is free for its check', () => {
    const row = rowOf(waiting(), 'm1', 2);
    assert.ok((row[3] ?? '').includes(fixPullRequest), row[3]);
    assert.doesNotMatch(row[3] ?? '', /check slot/);
  });

  it('says nothing of a slot when the Brewery sets no cap, though its check has a record', () => {
    const row = rowOf(waiting(), 'm1', undefined);
    assert.ok((row[3] ?? '').includes(fixPullRequest), row[3]);
    assert.doesNotMatch(row[3] ?? '', /check slot/);
  });

  it('says nothing of a slot on the row of a batch whose check has no record while another one waits', () => {
    const state = fold([
      ...stepBatch('c1', { deadlineAt: later, startedAt: now.toISOString() }),
      ...openedOnTap('m1'),
      slotRecord('m1', 'waits', later),
      ...openedOnTap('m2', 'ale', firstHead, second),
    ]);
    assert.ok(rowOf(state, 'm1', 1)[3]?.includes(mergedWaits(1, 1)));
    const row = rowOf(state, 'm2', 1);
    assert.ok((row[3] ?? '').includes(second), row[3]);
    assert.doesNotMatch(row[3] ?? '', /check slot/);
  });

  it('says nothing of a slot once its pull request ended', () => {
    const state = fold([
      ...stepBatch('c1', { deadlineAt: later, startedAt: now.toISOString() }),
      ...openedOnTap('m1'),
      slotRecord('m1', 'waits', later),
      eventBuilders['pull_request.ended']({
        batchId: 'm1',
        pullRequest: fixPullRequest,
        state: 'merged',
      }),
    ]);
    const row = rowOf(state, 'm1', 1);
    assert.ok((row[3] ?? '').includes(`merged: ${fixPullRequest}`), row[3]);
    assert.doesNotMatch(row[3] ?? '', /check slot/);
  });
});
