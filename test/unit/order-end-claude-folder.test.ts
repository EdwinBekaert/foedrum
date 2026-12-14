// The end of an order whose plan has a person's entry, a sub-order that touches only `.claude/`
// (ADR 1266): the entry never gets a batch or a pull request, so the order ends when its brewed
// sub-orders merged. Recorded events folded into a state, and the functions of each reader called
// with it: no loop, no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { type Batch, fold, type State } from '../../src/engine/fold.ts';
import { batchRows, splitMerged, subOrderRows } from '../../src/engine/order-end.ts';
import { orderEnd } from '../../src/engine/order-end-rows.ts';
import { pullRequestKey } from '../../src/engine/pull-request.ts';
import { subOrderPullRequests } from '../../src/engine/sibling-pull-requests.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const web = 'acme/web';
const routeBy = '2026-10-26T13:00:00.000Z';
const pr = 'https://github.com/acme/web/pull/7';

const brewed = (
  issue: number,
  touches: string,
): { issue: number; repo: string; touches: string[] } => ({
  issue,
  repo: web,
  touches: [touches],
});
const split = (...subOrders: ReturnType<typeof brewed>[]): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy }),
  eventBuilders['order.decomposed']({ batchId: '1-1', subOrders, dependencies: [] }),
  eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }),
];
const mergedSubOrder = (issue: number): Event[] => [
  eventBuilders['batch.ordered']({
    batchId: `${issue}-1`,
    order: { issue },
    parentBatchId: '1-1',
    routeBy,
  }),
  eventBuilders['effect.applied']({
    key: effectKey.encode(pullRequestKey(`${issue}-1`)),
    result: pr,
  }),
  eventBuilders['batch.on_tap']({ batchId: `${issue}-1`, pullRequests: [pr] }),
  eventBuilders['pull_request.ended']({
    batchId: `${issue}-1`,
    pullRequest: pr,
    state: 'merged',
  }),
];
const batchOf = (state: State, id: string): Batch =>
  state.batches.get(id) ?? assert.fail(`no batch ${id}`);

describe("a person's entry in the end of its order (ADR 1266)", () => {
  const api = brewed(10, 'src/api.ts');
  const page = brewed(11, '.claude/rules/demo.md');

  it('is no row of the order, so the order is done when its brewed sub-orders merged', () => {
    const state = fold([...split(api, page), ...mergedSubOrder(10)]);
    assert.deepEqual(
      subOrderPullRequests(state, 1).map(({ subOrder }) => subOrder),
      [10],
    );
    assert.deepEqual(orderEnd(subOrderRows(state, 1)), { kind: 'done', pullRequests: [pr] });
    assert.equal(splitMerged(state, batchOf(state, '1-1')), true);
    assert.equal(batchRows(state, batchOf(state, '1-1')).length, 1);
  });

  it('keeps the order open while a brewed sub-order has not merged, beside one', () => {
    const state = fold([...split(api, page)]);
    assert.equal(orderEnd(subOrderRows(state, 1))?.kind, 'open');
    assert.equal(splitMerged(state, batchOf(state, '1-1')), false);
  });

  it('is a row of the order when it touches a path that only starts like .claude/: regression test', () => {
    const near = brewed(11, '.claude-plugin/plugin.json');
    const state = fold([...split(api, near), ...mergedSubOrder(10)]);
    assert.deepEqual(
      subOrderPullRequests(state, 1).map(({ subOrder }) => subOrder),
      [10, 11],
    );
    assert.equal(orderEnd(subOrderRows(state, 1))?.kind, 'open');
    assert.equal(splitMerged(state, batchOf(state, '1-1')), false);
  });
});
