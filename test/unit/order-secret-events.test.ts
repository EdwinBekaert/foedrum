// The events of the secret scan of a claimed issue and its Stuck reason: where the log keeps them, what
// the fold makes of them, and that the store gives them back as they were written. No builder of
// test/helpers/events.ts builds them, so the tables that run every builder do not cover them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { logPathOf } from '../../src/engine/state-branch.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import {
  checkedAt,
  checkedEvent,
  commentPart,
  finding,
  issuePart,
  keptEvent,
  minute,
} from '../helpers/order-secrets.ts';
import { stuckAtEvents } from '../helpers/stuck-events.ts';

const ordered = [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 7, repo: 'acme/app' } }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'pint', reason: 'label' }),
];

describe('order.checked and order.kept', () => {
  it("go in their batch's log, as every event of a batch does", () => {
    const parts = [checkedAt(issuePart, minute(1))];
    assert.equal(logPathOf(checkedEvent('b1', parts)), 'batches/b1/events.jsonl');
    assert.equal(logPathOf(keptEvent('b2', parts)), 'batches/b2/events.jsonl');
  });

  it('give the store back what it was told, each in its place among the other events', () => {
    const store = openSqliteEventStore(':memory:');
    const events = [
      ...ordered,
      checkedEvent('b1', [checkedAt(issuePart, minute(1))]),
      keptEvent('b1', [checkedAt(commentPart(501), minute(4))]),
    ];
    store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
    assert.deepStrictEqual(
      store.eventsAfter(0).map(({ event }) => event),
      events,
    );
    store.close();
  });

  it("add their parts to the batch's record of what was checked, in the order they were written", () => {
    const state = fold([
      ...ordered,
      checkedEvent('b1', [checkedAt(issuePart, minute(1))]),
      keptEvent('b1', [checkedAt(commentPart(501), minute(4))]),
      checkedEvent('b1', [checkedAt(issuePart, minute(6))]),
    ]);
    assert.deepStrictEqual(state.batches.get('b1')?.checkedParts, [
      checkedAt(issuePart, minute(1)),
      checkedAt(commentPart(501), minute(4)),
      checkedAt(issuePart, minute(6)),
    ]);
  });
});

describe('a batch Stuck on sanitize', () => {
  const reason: StuckReason = {
    kind: 'sanitize',
    stepId: 'plan',
    found: [finding(issuePart, 3, 'GitHub token')],
    more: 4,
  };

  it('folds to a Stuck lane that holds the findings, and offers the answer and the cancel', () => {
    const lane = fold(stuckAtEvents('pint', reason)).batches.get('100-1')?.lane;
    assert.ok(lane?.kind === 'stuck');
    assert.deepStrictEqual(lane.reason, reason);
    assert.deepStrictEqual(lane.options, ['answer', 'cancel']);
  });
});
