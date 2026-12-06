// Where a sub-order a person dropped (ADR 1570) meets the record that a sub-order merged by hand
// (ADR 1496) and the claim of a split order (ADR 0545): a dropped sub-order takes no merge record,
// and the claim waits for the sub-orders that are neither merged nor dropped.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import { splitMerged } from '../../src/engine/order-end.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';
import { subOrderDropped } from '../helpers/sub-order-dropped.ts';
import { subOrderMerged } from '../helpers/sub-order-merged.ts';

const routeBy = '2026-12-06T13:00:00.000Z';
const why = 'measured again first';
const pullRequest = 'https://github.com/acme/web/pull/1489';

/** Order #136, planned by batch 136-1, split into #147 and #148, both in acme/web. */
const split: Event[] = [
  { type: 'batch.ordered', batchId: '136-1', order: { issue: 136 }, routeBy },
  {
    type: 'order.decomposed',
    batchId: '136-1',
    subOrders: [
      { issue: 147, repo: 'acme/web' },
      { issue: 148, repo: 'acme/web' },
    ],
    dependencies: [],
  },
  { type: 'batch.on_tap', batchId: '136-1', pullRequests: [] },
];

const batchOf = (state: State) => state.batches.get('136-1') ?? assert.fail('no batch 136-1');

describe('a sub-order a person dropped, beside the other records (ADR 1570)', () => {
  it('takes no record that it merged by hand, and says it was dropped and why', () => {
    const store = openSqliteEventStore(':memory:');
    try {
      store.withTransaction((tx) => {
        for (const event of [...split, subOrderDropped(148, why, '136-1')]) tx.append(event);
      });
      const log = createCommandLog({ store, recipes: fakeRecipes({}) });
      const now = new Date('2026-12-06T12:00:00.000Z');
      const decision = log.issue(
        { kind: 'merged', subOrders: [148], pullRequest, by: 'ada', via: 'terminal' },
        now,
      );
      assert.deepEqual(decision, { kind: 'refused', reason: `#148 was dropped: ${why}` });
    } finally {
      store.close();
    }
  });

  it('lets the claim of a split order go once the others merged', () => {
    const state = fold([
      ...split,
      subOrderMerged(147, pullRequest, '136-1'),
      subOrderDropped(148, why, '136-1'),
    ]);
    assert.equal(splitMerged(state, batchOf(state)), true);
  });

  it('keeps the claim of a split order while another sub-order is neither merged nor dropped', () => {
    const state = fold([...split, subOrderDropped(148, why, '136-1')]);
    assert.equal(splitMerged(state, batchOf(state)), false);
  });
});
