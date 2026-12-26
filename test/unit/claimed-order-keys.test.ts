// The breakdown of a claimed order is kept under its Brewery issue's number, and what reads it by the
// claimed target issue (a pause, a rank, the open-order limit, the claim) says so. Recorded events
// folded into a state, and the functions of each reader called with it: no loop, no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { orderBatches } from '../../src/cli/status.ts';
import { claimStandingOf, partOfClaimed } from '../../src/engine/claim-orders.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, orderKey, orderOfBatch, type State } from '../../src/engine/fold.ts';
import type { TargetIssue } from '../../src/engine/issue-claims.ts';
import { openOrders, startTally, waitingOrders } from '../../src/engine/limits.ts';
import { splitMerged } from '../../src/engine/order-end.ts';
import { planIssueEffects } from '../../src/engine/plan-issues.ts';
import { hasSubOrdersLeft } from '../../src/engine/ranks.ts';
import { readySubOrders } from '../../src/engine/ready-set.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { SubIssues } from '../../src/engine/sub-issues.ts';
import type { Event } from '../../src/schemas/events.ts';
import {
  approveClaimedPlan,
  CLAIMED_REPO,
  claimedOrderOpened,
  claimedRecipes,
  issueAccepted,
} from '../helpers/claimed-order-approval.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { createdOf } from '../helpers/fake-github-api.ts';

const web = CLAIMED_REPO;
const routeBy = '2026-10-26T13:00:00.000Z';
const pr = (n: number): string => `https://github.com/acme/web/pull/${n}`;

// Batch web-3 brews acme/web#3, whose order is the Brewery issue 20, split into 21 and 22.
const claimedOrdered: Event = eventBuilders['batch.ordered']({
  batchId: 'web-3',
  order: { issue: 3, repo: web },
  routeBy,
});
const orderOpened = claimedOrderOpened;
const split = eventBuilders['order.decomposed']({
  batchId: 'web-3',
  subOrders: [
    { issue: 21, repo: web },
    { issue: 22, repo: web },
  ],
});
const splitOnTap = eventBuilders['batch.on_tap']({ batchId: 'web-3' });
const subOrdered21 = eventBuilders['batch.ordered']({
  batchId: '21-1',
  order: { issue: 21 },
  parentBatchId: 'web-3',
  routeBy,
});
const subOrdered22 = eventBuilders['batch.ordered']({
  batchId: '22-1',
  order: { issue: 22 },
  parentBatchId: 'web-3',
  routeBy,
});
// Sub-order 21's pull request 5 and sub-order 22's pull request 6, each opened and merged.
const merged21: Event[] = [
  eventBuilders['batch.on_tap']({ batchId: '21-1', pullRequests: [pr(5)] }),
  eventBuilders['pull_request.ended']({ batchId: '21-1', pullRequest: pr(5), state: 'merged' }),
];
const merged22: Event[] = [
  eventBuilders['batch.on_tap']({ batchId: '22-1', pullRequests: [pr(6)] }),
  eventBuilders['pull_request.ended']({ batchId: '22-1', pullRequest: pr(6), state: 'merged' }),
];
const batchOf = (state: State, id: string) =>
  state.batches.get(id) ?? assert.fail(`no batch ${id}`);

describe("a claimed order's plan waits for its Brewery issue (ADR 0545)", () => {
  // The sub-issues are never asked: the plan is not applied until its order is known.
  const subIssues: SubIssues = new Proxy({} as SubIssues, {
    get: (_target, name) => assert.fail(`the plan asked ${String(name)}`),
  });

  it('applies nothing until the ledger records the Brewery issue, then the first issue', () => {
    const store = openSqliteEventStore(':memory:');
    try {
      const log = createCommandLog({ store, recipes: claimedRecipes });
      approveClaimedPlan(log);
      assert.equal(log.state().batches.get('web-3')?.lane.kind, 'on_tap');
      const effects = planIssueEffects({ subIssues });
      assert.deepStrictEqual(effects.due(log.state(), 'web-3'), []);
      issueAccepted(log, { kind: 'record', event: orderOpened });
      assert.deepStrictEqual(
        effects.due(log.state(), 'web-3').map((key) => key.effect),
        ['plan.api.issue'],
      );
    } finally {
      store.close();
    }
  });
});

describe("a sub-order's pull request is part of a claimed issue (ADR 0545)", () => {
  const state = fold([
    claimedOrdered,
    orderOpened,
    eventBuilders['order.decomposed']({ batchId: 'web-3', subOrders: [{ issue: 21, repo: web }] }),
    subOrdered21,
    eventBuilders['batch.ordered']({ batchId: 'web-21', order: { issue: 21, repo: web }, routeBy }),
    eventBuilders['batch.ordered']({ batchId: '5-1', order: { issue: 5 }, routeBy }),
    eventBuilders['order.decomposed']({ batchId: '5-1', subOrders: [{ issue: 6, repo: web }] }),
    eventBuilders['batch.ordered']({
      batchId: '6-1',
      order: { issue: 6 },
      parentBatchId: '5-1',
      routeBy,
    }),
  ]);

  it('names the claimed issue of the order a sub-order belongs to', () => {
    assert.deepStrictEqual(partOfClaimed(state, batchOf(state, '21-1')), { repo: web, issue: 3 });
  });

  it('names none for a sub-order of a Brewery order', () => {
    assert.equal(partOfClaimed(state, batchOf(state, '6-1')), undefined);
  });

  it("names none for a claimed issue's batch whose number is a sub-order's", () => {
    assert.equal(partOfClaimed(state, batchOf(state, 'web-21')), undefined);
  });
});

describe('the sub-orders left of a claimed order (ADR 0545)', () => {
  const order = { issue: 3, repo: web };

  it('are none while its Brewery issue is not open, though its target number is a Brewery order', () => {
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: '3-1', order: { issue: 3 }, routeBy }),
      eventBuilders['order.decomposed']({ batchId: '3-1', subOrders: [{ issue: 4, repo: web }] }),
      claimedOrdered,
    ]);
    assert.equal(hasSubOrdersLeft(state, { issue: 3 }), true);
    assert.equal(hasSubOrdersLeft(state, order), false);
  });

  it('are the ones of its breakdown with no batch yet', () => {
    const base = [claimedOrdered, orderOpened, split];
    assert.equal(hasSubOrdersLeft(fold(base), order), true);
    assert.equal(hasSubOrdersLeft(fold([...base, subOrdered21]), order), true);
    assert.equal(hasSubOrdersLeft(fold([...base, subOrdered21, subOrdered22]), order), false);
  });
});

describe("a claimed order's split batch holds its claim (ADR 0545)", () => {
  const base: Event[] = [claimedOrdered, orderOpened, split, splitOnTap, subOrdered21];
  const standing = (events: Event[]) => {
    const state = fold(events);
    return claimStandingOf(state, batchOf(state, 'web-3'), web);
  };

  it('is held until every sub-order has a merged pull request, then released by its effects', () => {
    assert.equal(standing(base), 'held');
    assert.equal(standing([...base, ...merged21]), 'held');
    const both = [...base, ...merged21, subOrdered22, ...merged22];
    assert.equal(standing(both), 'releasing');
    const applied = [
      'release.label',
      'release.comment',
      'release.order',
      'release.target',
      'release.ref',
    ].map((effect) =>
      eventBuilders['effect.applied']({ key: effectKey.encode({ batchId: 'web-3', effect }) }),
    );
    // The claim ref goes last: while it is not recorded the claim is still releasing.
    assert.equal(standing([...both, ...applied.slice(0, 3)]), 'releasing');
    assert.equal(standing([...both, ...applied.slice(0, 4)]), 'releasing');
    assert.equal(standing([...both, ...applied]), 'released');
  });

  it('has merged nothing while the breakdown lists no sub-order, and is no split without one', () => {
    const empty = fold([
      claimedOrdered,
      orderOpened,
      eventBuilders['order.decomposed']({ batchId: 'web-3', subOrders: [] }),
      splitOnTap,
    ]);
    assert.equal(splitMerged(empty, batchOf(empty, 'web-3')), false);
    const whole = fold([
      claimedOrdered,
      orderOpened,
      eventBuilders['batch.on_tap']({ batchId: 'web-3', pullRequests: [pr(1)] }),
    ]);
    assert.equal(splitMerged(whole, batchOf(whole, 'web-3')), undefined);
  });
});

describe("a claimed order's sub-orders follow its pause and its stop (ADR 0545)", () => {
  const base: Event[] = [claimedOrdered, orderOpened, split, splitOnTap];
  const ready = (...events: Event[]) =>
    readySubOrders(fold([...base, ...events])).map((s) => s.issue);

  it("holds them under a pause of its target issue, never under one of its Brewery issue's number", () => {
    assert.deepStrictEqual(ready(), [21, 22]);
    assert.deepStrictEqual(
      ready(eventBuilders['order.paused']({ order: { issue: 3, repo: web } })),
      [],
    );
    assert.deepStrictEqual(
      ready(eventBuilders['order.paused']({ order: { issue: 20 } })),
      [21, 22],
    );
  });

  it('holds them while a batch of one of them is stopped, not while it is Stuck for another reason', () => {
    const stopped = eventBuilders['batch.stuck']({
      batchId: '21-1',
      reason: { kind: 'stopped', stepId: 'plan', by: 'ada', via: 'terminal' },
      remindAt: routeBy,
    });
    const routing = eventBuilders['batch.stuck']({
      batchId: '21-1',
      reason: { kind: 'routing', deadlineAt: routeBy },
      remindAt: routeBy,
    });
    assert.deepStrictEqual(ready(subOrdered21, stopped), []);
    assert.deepStrictEqual(ready(subOrdered21, routing), [22]);
  });

  it("names the claimed issue as the order of a sub-order's batch, and its own for a Brewery order", () => {
    const state = fold([
      ...base,
      subOrdered21,
      eventBuilders['batch.ordered']({ batchId: '5-1', order: { issue: 5 }, routeBy }),
    ]);
    assert.equal(orderKey(orderOfBatch(state, batchOf(state, '21-1'))), `${web}#3`);
    assert.equal(orderKey(orderOfBatch(state, batchOf(state, '5-1'))), '#5');
  });
});

describe("a claimed order's slot of the open-order limit (ADR 0545)", () => {
  const base: Event[] = [claimedOrdered, orderOpened, split, splitOnTap];
  // Sub-order 21's batch, routed to nip and its plan scheduled.
  const brewing21: Event[] = [
    subOrdered21,
    recipeChosenBy.label({ batchId: '21-1', reason: 'label' }),
    eventBuilders['step.scheduled']({ batchId: '21-1', stepId: 'plan', deadlineAt: routeBy }),
  ];
  const listed = (number: number): TargetIssue => ({
    number,
    state: 'open',
    pullRequest: false,
    labels: ['foedrum:sub-order', 'recipe:nip'],
    milestone: undefined,
    assignees: [],
    author: 'alice',
    created: createdOf(number),
    blockedBy: 0,
  });

  it('is one while a sub-order brews, and none while its sub-orders are only to start', () => {
    assert.deepStrictEqual([...openOrders(fold(base)).keys()], []);
    assert.deepStrictEqual([...openOrders(fold([...base, ...brewing21])).keys()], [`${web}#3`]);
  });

  it("holds a claimed order's sub-order at its recipe's concurrency, as any sub-order", () => {
    const state = fold([...base, ...brewing21]);
    const limits = { openOrders: 5, recipe: (name: string) => (name === 'nip' ? 1 : undefined) };
    const tally = startTally(state, [listed(21), listed(22)], limits);
    const entry = {
      order: { issue: 3, repo: web },
      created: createdOf(22),
      source: 0,
      subOrder: { issue: 22, parentBatchId: 'web-3' },
    };
    assert.deepStrictEqual(tally.hold(entry), { kind: 'recipe', recipe: 'nip', limit: 1 });
    // A target issue not claimed yet has no recipe of its own to count.
    assert.equal(
      tally.hold({ order: { issue: 9, repo: web }, created: createdOf(9), source: 1 }),
      undefined,
    );
  });
});

describe('a continued claimed order whose sub-orders have not started waits for a slot (ADR 0464, ADR 0545)', () => {
  // The split batch web-3 is On tap with both sub-orders to start; order #5 is the one open order.
  const base: Event[] = [claimedOrdered, orderOpened, split, splitOnTap];
  const breweryOrder = eventBuilders['batch.ordered']({
    batchId: '5-1',
    order: { issue: 5 },
    routeBy,
  });
  const claimed = { issue: 3, repo: web };

  it('is in the waiting list under its claimed key once continued at the limit', () => {
    const state = fold([
      ...base,
      breweryOrder,
      eventBuilders['order.paused']({ order: claimed }),
      eventBuilders['order.continued']({ order: claimed }),
    ]);
    assert.deepStrictEqual(state.pauses.continued, [`${web}#3`]);
    assert.deepStrictEqual([...waitingOrders(state, 1).keys()], [`${web}#3`]);
    assert.deepStrictEqual([...openOrders(state, 1).keys()], ['#5']);
  });

  it('is in the waiting list behind the order that continued before it, once every order continues at the limit', () => {
    const state = fold([
      breweryOrder,
      ...base,
      eventBuilders['order.paused']({}),
      eventBuilders['order.continued']({}),
    ]);
    assert.deepStrictEqual(state.pauses.continued, ['#5', `${web}#3`]);
    assert.deepStrictEqual([...waitingOrders(state, 1).keys()], [`${web}#3`]);
    assert.deepStrictEqual([...openOrders(state, 1).keys()], ['#5']);
  });

  it('keeps the slot it has when the open orders are below the limit: regression test', () => {
    const state = fold([
      ...base,
      eventBuilders['order.paused']({ order: claimed }),
      eventBuilders['order.continued']({ order: claimed }),
    ]);
    assert.deepStrictEqual([...openOrders(state, 1).keys()], [`${web}#3`]);
    assert.deepStrictEqual([...waitingOrders(state, 1).keys()], []);
  });
});

describe("the batches of a claimed order's Brewery issue (ADR 0545)", () => {
  it('are its own and its sub-orders, as for a Brewery order', () => {
    const state = fold([claimedOrdered, orderOpened, split, splitOnTap, subOrdered21]);
    assert.deepStrictEqual(
      orderBatches(state, { issue: 20 }).map(({ id }) => id),
      ['web-3', '21-1'],
    );
  });
});
