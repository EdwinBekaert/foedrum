// How much of the ledger an `order.continued` event reads: every command folds the whole log again,
// so its cost may grow with the batches, never with their square.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import type { Event, OrderRef } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const web = 'acme/web';
const routeBy = '2026-10-26T13:00:00.000Z';

/** A ledger that counts how often it is read. */
class CountedEffects extends Map<string, unknown> {
  reads = 0;
  override get(key: string): unknown {
    this.reads += 1;
    return super.get(key);
  }
  override has(key: string): boolean {
    this.reads += 1;
    return super.has(key);
  }
}

// Claimed order `n` of acme/web, whose Brewery issue is split into one sub-order that brews.
const splitOrder = (n: number): Event[] => {
  const batchId = `web-${n}`;
  const subOrder = 2000 + n;
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue: n, repo: web }, routeBy }),
    eventBuilders['effect.applied']({
      key: effectKey.encode({ batchId, effect: 'order.issue' }),
      result: 1000 + n,
    }),
    eventBuilders['order.decomposed']({ batchId, subOrders: [{ issue: subOrder, repo: web }] }),
    eventBuilders['batch.on_tap']({ batchId }),
    eventBuilders['batch.ordered']({
      batchId: `${subOrder}-1`,
      order: { issue: subOrder },
      parentBatchId: batchId,
      routeBy,
    }),
  ];
};

const splitOrders = (count: number): Event[] =>
  Array.from({ length: count }, (_, at) => splitOrder(at + 1)).flat();

/** The ledger reads of continuing `order`, or every order, among `count` split orders. */
const readsOf = (count: number, order?: OrderRef): number => {
  const which = order === undefined ? {} : { order };
  const paused: State = fold([...splitOrders(count), eventBuilders['order.paused'](which)]);
  const effects = new CountedEffects(paused.effects);
  effects.reads = 0;
  fold([eventBuilders['order.continued'](which)], { ...paused, effects });
  return effects.reads;
};

describe('the ledger reads of a continued order', () => {
  it('at most double with twice the orders when every order continues', () => {
    const [ten, twenty] = [readsOf(10), readsOf(20)];
    assert.ok(ten > 0);
    assert.ok(twenty <= 2 * ten, `${ten} reads for 10 orders, ${twenty} for 20`);
  });

  it('at most double with twice the orders when one order continues', () => {
    // The last one ordered, so no earlier batch ends the search for a live one.
    const ten = readsOf(10, { issue: 10, repo: web });
    const twenty = readsOf(20, { issue: 20, repo: web });
    assert.ok(ten > 0);
    assert.ok(twenty <= 2 * ten, `${ten} reads for 10 orders, ${twenty} for 20`);
  });
});
