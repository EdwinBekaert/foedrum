// How an order ends decides whether the `orders` input still lists it (#1733): a merged or closed
// pull request ends it at the time the intake recorded, a cancel at its own, and a batch that is
// ended with no time recorded is left out. Pure, no GitHub.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Batch, fold, type State } from '../../src/engine/fold.ts';
import { ordersInput, ordersListed } from '../../src/engine/orders-input.ts';
import type { Event } from '../../src/schemas/events.ts';
import { cancelledAt, claimed, onTap } from '../helpers/claimed-orders.ts';
import { endedAs, ledgerOpened } from '../helpers/pull-request-ledger.ts';

const day = 24 * 60 * 60 * 1000;
const now = Date.parse('2026-12-15T12:00:00.000Z');
const daysAgo = (days: number): string => new Date(now - days * day).toISOString();
const pull = 'https://github.com/acme/web/pull/31';
const other = 'https://github.com/acme/web/pull/32';

const batchOf = (state: State, id: string): Batch => {
  const found = state.batches.get(id);
  assert.ok(found !== undefined, `no batch ${id}`);
  return found;
};
const idsOf = (state: State): string[] =>
  ordersListed(state, batchOf(state, 'web-7'), now).map(({ id }) => id);

describe('ordersListed: an order that ended by its pull request', () => {
  it('lists an order whose pull request merged 29 days ago and drops one that merged 31 days ago', () => {
    for (const [days, listed] of [
      [29, ['web-8']],
      [31, []],
    ] as const) {
      const state = fold([
        ...claimed('web-7', 7, 19),
        ...claimed('web-8', 8, 20),
        onTap('web-8', pull),
        endedAs('web-8', pull, 'merged', daysAgo(days)),
      ]);
      assert.deepEqual(idsOf(state), listed, `${days} days ago`);
    }
  });

  it('takes the end of the latest pull request of an order with two', () => {
    const state = fold([
      ...claimed('web-7', 7, 19),
      ...claimed('web-8', 8, 20),
      onTap('web-8', pull, other),
      endedAs('web-8', pull, 'closed', daysAgo(40)),
      endedAs('web-8', other, 'merged', daysAgo(1)),
    ]);
    assert.deepEqual(idsOf(state), ['web-8']);
  });

  it('keeps an order with one pull request still open however long ago the other ended', () => {
    const state = fold([
      ...claimed('web-7', 7, 19),
      ...claimed('web-8', 8, 20),
      onTap('web-8', pull, other),
      endedAs('web-8', pull, 'merged', daysAgo(90)),
    ]);
    assert.deepEqual(idsOf(state), ['web-8']);
  });

  it('drops an order that is ended with no time recorded for its end', () => {
    const state = fold([
      ...claimed('web-7', 7, 19),
      ...claimed('web-8', 8, 20),
      cancelledAt('web-8', daysAgo(1)),
    ]);
    const { stoppedAt: _, ...untimed } = batchOf(state, 'web-8');
    const batches = new Map(state.batches).set('web-8', untimed);
    assert.deepEqual(idsOf({ ...state, batches }), []);
    assert.deepEqual(idsOf(state), ['web-8']);
  });
});

describe('ordersInput: what an entry says of a pull request and of a Brewery issue', () => {
  const textOf = (events: Event[]): string => {
    const state = fold(events);
    const input = ordersInput(state, batchOf(state, 'web-7'), now, () => undefined);
    assert.ok(input !== undefined);
    return input.text;
  };

  it('names how an ended pull request ended, and an open one as open', () => {
    const text = textOf([
      ...claimed('web-7', 7, 19),
      ...claimed('web-8', 8, 20),
      onTap('web-8', pull, other),
      endedAs('web-8', pull, 'merged', daysAgo(1)),
    ]);
    assert.match(text, /pull\/31 \(merged\)/);
    assert.match(text, /pull\/32 \(open\)/);
  });

  it('lists the pull request the ledger opened for an order that is not on tap', () => {
    const text = textOf([
      ...claimed('web-7', 7, 19),
      ...claimed('web-8', 8, 20),
      ledgerOpened('web-8', pull),
    ]);
    assert.match(text, /pull\/31 \(open\)/);
  });

  it('says an order has no Brewery issue yet, and gives its target issue', () => {
    const [ordered] = claimed('web-8', 8, 20);
    assert.ok(ordered !== undefined);
    const text = textOf([...claimed('web-7', 7, 19), ordered]);
    assert.match(text, /No Brewery issue yet, acme\/web#8/);
    assert.doesNotMatch(text, /Brewery issue #\d/);
  });
});
