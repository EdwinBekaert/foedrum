// The breakdown of a claimed order is kept under its Brewery issue's number, and what reads it by the
// claimed target issue (a pause, a rank, the open-order limit, the claim) says so (ADR 0545). Recorded
// events folded into a state, and the functions of each reader called with it: no loop, no network
// (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { orderBatches } from '../../src/cli/status.ts';
import { claimStandingOf, partOfClaimed } from '../../src/engine/claim-orders.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold, orderKey, orderOfBatch, type State } from '../../src/engine/fold.ts';
import type { TargetIssue } from '../../src/engine/issue-claims.ts';
import { openOrders, startTally } from '../../src/engine/limits.ts';
import { splitMerged } from '../../src/engine/order-end.ts';
import { planIssueEffects } from '../../src/engine/plan-issues.ts';
import { hasSubOrdersLeft } from '../../src/engine/ranks.ts';
import { readySubOrders } from '../../src/engine/ready-set.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { SubIssues } from '../../src/engine/sub-issues.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { PlanReport } from '../../src/schemas/plan.ts';
import { createdOf } from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const web = 'acme/web';
const routeBy = '2026-10-26T13:00:00.000Z';
const at = '2026-10-15T12:00:00.000Z';
const pr = (n: number): string => `https://github.com/acme/web/pull/${n}`;

// Batch web-3 brews acme/web#3, whose order is the Brewery issue 20, split into 21 and 22.
const claimedOrdered: Event = {
  type: 'batch.ordered',
  batchId: 'web-3',
  order: { issue: 3, repo: web },
  routeBy,
};
const orderOpened: Event = {
  type: 'effect.applied',
  key: effectKey.encode({ batchId: 'web-3', effect: 'order.issue' }),
  result: 20,
};
const split = (...issues: number[]): Event => ({
  type: 'order.decomposed',
  batchId: 'web-3',
  subOrders: issues.map((issue) => ({ issue, repo: web })),
  dependencies: [],
});
const onTap = (batchId: string, ...pullRequests: string[]): Event => ({
  type: 'batch.on_tap',
  batchId,
  pullRequests,
});
const subOrdered = (issue: number): Event => ({
  type: 'batch.ordered',
  batchId: `${issue}-1`,
  order: { issue },
  parentBatchId: 'web-3',
  routeBy,
});
const merged = (issue: number, n: number): Event[] => [
  onTap(`${issue}-1`, pr(n)),
  { type: 'pull_request.ended', batchId: `${issue}-1`, pullRequest: pr(n), state: 'merged' },
];
const batchOf = (state: State, id: string) =>
  state.batches.get(id) ?? assert.fail(`no batch ${id}`);

describe("a claimed order's plan waits for its Brewery issue (ADR 0545)", () => {
  const recipes = fakeRecipes({ pale: fakeRecipe({ steps: ['plan'], pullRequests: [] }) });
  const plan: PlanReport = {
    subOrders: [
      {
        id: 'api',
        title: 'Build api',
        repo: web,
        size: { lines: 300, mechanism: 'one endpoint' },
        doneWhen: 'api answers 200',
        touches: [{ path: 'src/api.ts' }],
        dependencies: [],
        recipe: 'tdd',
        why: 'a test can pin it',
        ready: true,
      },
    ],
  };
  const planned: Ending = {
    kind: 'succeeded',
    output: JSON.parse(
      JSON.stringify({ status: 'done', summary: 'A plan', assumptions: [], ...plan }),
    ),
  };
  // The sub-issues are never asked: the plan is not applied until its order is known.
  const subIssues: SubIssues = new Proxy({} as SubIssues, {
    get: (_target, name) => assert.fail(`the plan asked ${String(name)}`),
  });

  it('applies nothing until the ledger records the Brewery issue, then the first issue', () => {
    const store = openSqliteEventStore(':memory:');
    try {
      const log = createCommandLog({ store, recipes });
      const issue = (command: Parameters<typeof log.issue>[0]): void => {
        const decision = log.issue(command, new Date(at));
        assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
      };
      issue({ kind: 'order', batchId: 'web-3', order: { issue: 3, repo: web } });
      issue({ kind: 'route', batchId: 'web-3', recipe: 'pale', reason: 'label', source: 'label' });
      const ref = { batchId: 'web-3', stepId: 'plan', attempt: 1 };
      issue({ kind: 'record', event: { type: 'step.started', at, ...ref } });
      issue({ kind: 'finish', ...ref, ending: planned });
      issue({ kind: 'approve', batchId: 'web-3', by: 'grace', via: 'terminal' });
      assert.equal(log.state().batches.get('web-3')?.lane.kind, 'on_tap');
      const effects = planIssueEffects({ subIssues });
      assert.deepStrictEqual(effects.due(log.state(), 'web-3'), []);
      issue({ kind: 'record', event: orderOpened });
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
    split(21),
    subOrdered(21),
    { type: 'batch.ordered', batchId: 'web-21', order: { issue: 21, repo: web }, routeBy },
    { type: 'batch.ordered', batchId: '5-1', order: { issue: 5 }, routeBy },
    {
      type: 'order.decomposed',
      batchId: '5-1',
      subOrders: [{ issue: 6, repo: web }],
      dependencies: [],
    },
    { type: 'batch.ordered', batchId: '6-1', order: { issue: 6 }, parentBatchId: '5-1', routeBy },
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
      { type: 'batch.ordered', batchId: '3-1', order: { issue: 3 }, routeBy },
      {
        type: 'order.decomposed',
        batchId: '3-1',
        subOrders: [{ issue: 4, repo: web }],
        dependencies: [],
      },
      claimedOrdered,
    ]);
    assert.equal(hasSubOrdersLeft(state, { issue: 3 }), true);
    assert.equal(hasSubOrdersLeft(state, order), false);
  });

  it('are the ones of its breakdown with no batch yet', () => {
    const base = [claimedOrdered, orderOpened, split(21, 22)];
    assert.equal(hasSubOrdersLeft(fold(base), order), true);
    assert.equal(hasSubOrdersLeft(fold([...base, subOrdered(21)]), order), true);
    assert.equal(hasSubOrdersLeft(fold([...base, subOrdered(21), subOrdered(22)]), order), false);
  });
});

describe("a claimed order's split batch holds its claim (ADR 0545)", () => {
  const base: Event[] = [
    claimedOrdered,
    orderOpened,
    split(21, 22),
    onTap('web-3'),
    subOrdered(21),
  ];
  const standing = (events: Event[]) => {
    const state = fold(events);
    return claimStandingOf(state, batchOf(state, 'web-3'), web);
  };

  it('is held until every sub-order has a merged pull request, then released by its effects', () => {
    assert.equal(standing(base), 'held');
    assert.equal(standing([...base, ...merged(21, 5)]), 'held');
    const both = [...base, ...merged(21, 5), subOrdered(22), ...merged(22, 6)];
    assert.equal(standing(both), 'releasing');
    const applied = ['release.label', 'release.comment', 'release.order', 'release.ref'].map(
      (effect): Event => ({
        type: 'effect.applied',
        key: effectKey.encode({ batchId: 'web-3', effect }),
        result: null,
      }),
    );
    assert.equal(standing([...both, ...applied]), 'released');
  });

  it('has merged nothing while the breakdown lists no sub-order, and is no split without one', () => {
    const empty = fold([claimedOrdered, orderOpened, split(), onTap('web-3')]);
    assert.equal(splitMerged(empty, batchOf(empty, 'web-3')), false);
    const whole = fold([claimedOrdered, orderOpened, onTap('web-3', pr(1))]);
    assert.equal(splitMerged(whole, batchOf(whole, 'web-3')), undefined);
  });
});

describe("a claimed order's sub-orders follow its pause and its stop (ADR 0545)", () => {
  const base: Event[] = [claimedOrdered, orderOpened, split(21, 22), onTap('web-3')];
  const ready = (...events: Event[]) =>
    readySubOrders(fold([...base, ...events])).map((s) => s.issue);
  const paused = (order: { issue: number; repo?: string }): Event => ({
    type: 'order.paused',
    order,
    by: 'ada',
    via: 'terminal',
  });
  const stuck = (batchId: string, kind: 'stopped' | 'routing'): Event => ({
    type: 'batch.stuck',
    at,
    batchId,
    reason:
      kind === 'stopped'
        ? { kind, stepId: 'plan', by: 'ada', via: 'terminal' }
        : { kind, deadlineAt: routeBy },
    options: ['retry'],
    remindAt: routeBy,
  });

  it("holds them under a pause of its target issue, never under one of its Brewery issue's number", () => {
    assert.deepStrictEqual(ready(), [21, 22]);
    assert.deepStrictEqual(ready(paused({ issue: 3, repo: web })), []);
    assert.deepStrictEqual(ready(paused({ issue: 20 })), [21, 22]);
  });

  it('holds them while a batch of one of them is stopped, not while it is Stuck for another reason', () => {
    assert.deepStrictEqual(ready(subOrdered(21), stuck('21-1', 'stopped')), []);
    assert.deepStrictEqual(ready(subOrdered(21), stuck('21-1', 'routing')), [22]);
  });

  it("names the claimed issue as the order of a sub-order's batch, and its own for a Brewery order", () => {
    const state = fold([
      ...base,
      subOrdered(21),
      { type: 'batch.ordered', batchId: '5-1', order: { issue: 5 }, routeBy },
    ]);
    assert.equal(orderKey(orderOfBatch(state, batchOf(state, '21-1'))), `${web}#3`);
    assert.equal(orderKey(orderOfBatch(state, batchOf(state, '5-1'))), '#5');
  });
});

describe("a claimed order's slot of the open-order limit (ADR 0545)", () => {
  const base: Event[] = [claimedOrdered, orderOpened, split(21, 22), onTap('web-3')];
  const brewing = (issue: number): Event[] => [
    subOrdered(issue),
    {
      type: 'batch.recipe_chosen',
      batchId: `${issue}-1`,
      recipe: 'nip',
      reason: 'label',
      source: 'label',
    },
    {
      type: 'step.scheduled',
      batchId: `${issue}-1`,
      stepId: 'plan',
      attempt: 1,
      deadlineAt: routeBy,
    },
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

  it('is one, whether a sub-order brews or is still to start', () => {
    assert.deepStrictEqual([...openOrders(fold(base)).keys()], [`${web}#3`]);
    assert.deepStrictEqual([...openOrders(fold([...base, ...brewing(21)])).keys()], [`${web}#3`]);
  });

  it("holds a claimed order's sub-order at its recipe's concurrency, as any sub-order", () => {
    const state = fold([...base, ...brewing(21)]);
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

describe("the batches of a claimed order's Brewery issue (ADR 0545)", () => {
  it('are its own and its sub-orders, as for a Brewery order', () => {
    const state = fold([
      claimedOrdered,
      orderOpened,
      split(21, 22),
      onTap('web-3'),
      subOrdered(21),
    ]);
    assert.deepStrictEqual(
      orderBatches(state, { issue: 20 }).map(({ id }) => id),
      ['web-3', '21-1'],
    );
  });
});
