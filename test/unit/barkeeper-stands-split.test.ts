// What a person decided on an order between the approval of its plan and the breakdown the driver
// records after it, in the order the engine writes them. Through runCli on an in-memory event store:
// no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EventStore } from '../../src/engine/event-store.ts';
import { append, eventsOf } from '../helpers/barkeeper.ts';
import {
  accepts,
  at,
  decisions,
  issue,
  PERSON,
  refuses,
  review,
  storeOf,
} from '../helpers/barkeeper-stands.ts';
import { eventBuilders } from '../helpers/events.ts';

const approve = (store: EventStore): void => {
  review(store, 'plan');
  issue(store, { kind: 'approve', batchId: 'b1', ...PERSON });
};

/** The breakdown as the driver records it: it names the approval it applies. */
const breakDown = (store: EventStore, touches: string[] = ['src/a.ts']): void => {
  const subOrders = [{ issue: 101, repo: 'acme/api', touches, entry: 'api' }];
  const plan = { stepId: 'plan', attempt: 1 };
  const event = eventBuilders['order.decomposed']({ subOrders, plan });
  issue(store, { kind: 'record', event });
};

const startSubOrder = (store: EventStore): void => {
  append(store, [
    eventBuilders['batch.ordered']({
      batchId: 'b2',
      order: { issue: 101 },
      parentBatchId: 'b1',
      routeBy: at,
    }),
  ]);
};

const pauseAll = ['pause', '--all'];

describe('what stands on an order whose plan is approved and not yet split', () => {
  for (const [word, decide, stands] of [
    ['a rank', decisions.ranked, /rank/i],
    ['a continue', decisions.continued, /continu/i],
  ] as const) {
    it(`holds ${word} at the approval and past the breakdown`, async () => {
      const store = storeOf();
      decide(store);
      approve(store);
      await refuses(store, pauseAll, stands);
      breakDown(store);
      await refuses(store, pauseAll, stands);
      startSubOrder(store);
      await refuses(store, ['pause', '100'], stands);
    });
  }

  it('takes a continue --all given before the breakdown', async () => {
    const store = storeOf();
    approve(store);
    decisions.continuedAll(store);
    await refuses(store, pauseAll, /continu/i);
    breakDown(store);
    startSubOrder(store);
    // By name, only the order's own stand refuses: the --all itself does not.
    await refuses(store, ['pause', '100'], /continu/i);
  });

  it('ends at a breakdown that leaves no sub-order to start', async () => {
    const store = storeOf();
    decisions.ranked(store);
    approve(store);
    breakDown(store, ['.claude/rules/cli.md']);
    assert.ok(eventsOf(store).some(({ type }) => type === 'order.ended'));
    await accepts(store, pauseAll);
  });
});
