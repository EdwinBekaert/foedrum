// The batch a person's record of a sub-order goes under (ADR 1496, ADR 1570): its order's latest
// batch, and a broken state that has none is refused loudly.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { orderBatchOf } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const routeBy = '2026-12-06T13:00:00.000Z';

/** Order #136, planned by batch 136-1, split into #148; a second breakdown by batch 136-2 keeps it. */
const events: Event[] = [
  eventBuilders['batch.ordered']({ batchId: '136-1', order: { issue: 136 }, routeBy }),
  eventBuilders['order.decomposed']({
    batchId: '136-1',
    subOrders: [{ issue: 148, repo: 'acme/web' }],
    dependencies: [],
  }),
  eventBuilders['batch.on_tap']({ batchId: '136-1', pullRequests: [] }),
  eventBuilders['batch.ordered']({ batchId: '136-2', order: { issue: 136 }, routeBy }),
];

describe('the batch a sub-order record goes under', () => {
  it("is its order's latest batch", () => {
    assert.equal(orderBatchOf(fold(events), 148), '136-2');
  });

  it('is refused for an issue that is no sub-order', () => {
    assert.throws(() => orderBatchOf(fold(events), 999), /sub-order #999's order has no batch/);
  });

  it('is refused for a sub-order whose order the state does not hold', () => {
    const state = fold(events);
    const broken = { ...state, orders: new Map() };
    assert.throws(() => orderBatchOf(broken, 148), /sub-order #148's order has no batch/);
  });
});
