// What two sub-orders of a plan share in their `touches` holds neither: ready ones start side by side,
// and `foedrum status` names no wait. Recorded events and a fake listing, no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import {
  createIntake,
  type IntakeNotice,
  type IntakeOptions,
  type TargetTracker,
} from '../../src/engine/intake.ts';
import type { Claimant, TargetIssue } from '../../src/engine/issue-claims.ts';
import { type Limits, limitLines } from '../../src/engine/limits.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { SubOrderRef } from '../../src/schemas/events.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { createdOf } from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';

const brewery = 'alice/brewery';
const web = 'acme/web';
const now = new Date('2026-10-30T09:00:00.000Z');
const alice: Claimant = { brewery, login: 'alice' };
const recipes = fakeRecipes({ half: fakeRecipe({ steps: ['plan'] }) });
const unlimited: Limits = { openOrders: 20, recipe: () => undefined };

const issue = (number: number, labels: readonly string[] = ['recipe:half']): TargetIssue => ({
  number,
  state: 'open',
  pullRequest: false,
  labels: [...labels],
  milestone: undefined,
  assignees: [],
  author: 'alice',
  created: createdOf(number),
  blockedBy: 0,
});

/** A sub-order of order #1's breakdown: its issue, its repository and the paths it touches. */
interface Sub {
  issue: number;
  repo?: string;
  touches?: string[];
}

describe('ready sub-orders whose touches overlap (#2378)', () => {
  let store: EventStore;
  let log: CommandLog;
  let notices: IntakeNotice[];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    notices = [];
  });
  afterEach(() => store.close());

  /** The Brewery's issues `numbers`, each with its recipe label but those `unlabelled`. */
  const tracker = (
    numbers: readonly number[],
    unlabelled: readonly number[] = [],
  ): TargetTracker => ({
    issues: async (repo) =>
      repo === brewery
        ? [1, ...numbers].map((number) =>
            unlabelled.includes(number) ? issue(number, []) : issue(number),
          )
        : [],
    pullRequest: async () => 'open',
    labelsAdded: addedByAuthor(() => []),
    blockers: blockersNotRead,
  });
  const intake = (
    numbers: readonly number[],
    options: Partial<IntakeOptions> = {},
    unlabelled: readonly number[] = [],
  ) =>
    createIntake({
      log,
      brewery,
      tracker: tracker(numbers, unlabelled),
      claims: fakeGitHub().host,
      claimant: alice,
      authors: ['alice'],
      repositories: [],
      capacity: 10,
      limits: unlimited,
      clock: () => now,
      report: (notice) => notices.push(notice),
      ...options,
    });
  const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  const route = (batchId: string): void =>
    accept({ kind: 'route', batchId, recipe: 'half', reason: 'label', source: 'label' });
  /** Order #1 is brewing and broken down into `subs`, all ready, in the plan's order. */
  const breakdown = (subs: readonly Sub[]): number[] => {
    accept({ kind: 'order', batchId: '1-1', order: { issue: 1 } });
    route('1-1');
    accept({
      kind: 'record',
      event: eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: subs.map(({ issue: number, repo = web, touches }) =>
          touches === undefined ? { issue: number, repo } : { issue: number, repo, touches },
        ),
        dependencies: [],
      }),
    });
    return subs.map((sub) => sub.issue);
  };
  /** The sub-order `number` brews already, ordered and routed by an earlier pass. */
  const brewingAlready = (number: number): void => {
    const batchId = `${number}-1`;
    accept({ kind: 'order', batchId, order: { issue: number }, parentBatchId: '1-1' });
    route(batchId);
  };
  /** The sub-order `number` was ordered by an earlier pass, and its route is held. */
  const orderedAlready = (number: number): void => {
    accept({
      kind: 'order',
      batchId: `${number}-1`,
      order: { issue: number },
      parentBatchId: '1-1',
    });
  };
  const lanes = () => [...log.state().batches.values()].map(({ id, lane }) => `${id} ${lane.kind}`);
  const held = () => notices.filter((notice) => notice.kind === 'held');

  describe('what a pass starts', () => {
    it('starts two sub-orders that touch the same path side by side, and reports none held', async () => {
      const numbers = breakdown([
        { issue: 10, touches: ['src/engine/limits.ts'] },
        { issue: 11, touches: ['src/engine/intake.ts', 'src/engine/limits.ts'] },
      ]);
      await intake(numbers).poll();
      assert.deepStrictEqual(lanes(), ['1-1 brewing', '10-1 brewing', '11-1 brewing']);
      assert.deepStrictEqual(held(), []);
    });

    it('starts a sub-order that touches a path under a folder another touches', async () => {
      const numbers = breakdown([
        { issue: 10, touches: ['test/unit'] },
        { issue: 11, touches: ['test/unit/limits.test.ts'] },
      ]);
      await intake(numbers).poll();
      assert.deepStrictEqual(lanes(), ['1-1 brewing', '10-1 brewing', '11-1 brewing']);
      assert.deepStrictEqual(held(), []);
    });

    it('starts a sub-order beside one that already brews and touches the same path', async () => {
      const numbers = breakdown([
        { issue: 10, touches: ['src/app.ts'] },
        { issue: 11, touches: ['src/app.ts'] },
      ]);
      brewingAlready(11);
      await intake(numbers).poll();
      assert.deepStrictEqual(lanes(), ['1-1 brewing', '11-1 brewing', '10-1 brewing']);
      assert.deepStrictEqual(held(), []);
    });

    it('starts a sub-order beside one that touches the same path and stays Ordered', async () => {
      // 10's issue has no recipe label yet, so no pass routes it.
      const numbers = breakdown([
        { issue: 10, touches: ['src/app.ts'] },
        { issue: 11, touches: ['src/app.ts'] },
      ]);
      orderedAlready(10);
      await intake(numbers, {}, [10]).poll();
      assert.deepStrictEqual(lanes(), ['1-1 brewing', '10-1 ordered', '11-1 brewing']);
      assert.deepStrictEqual(held(), []);
    });
  });

  it('foedrum status names no wait for a sub-order whose touches overlap those of one that brews', () => {
    breakdown([
      { issue: 10, touches: ['src/app.ts'] },
      { issue: 11, touches: ['src/app.ts'] },
    ]);
    brewingAlready(10);
    assert.deepStrictEqual(limitLines(log.state(), { ...unlimited, openOrders: 1 }), [
      'open orders: 1 of 1 (#1); new orders wait',
    ]);
  });

  it('the fold keeps the touches of the latest breakdown that lists a sub-order: regression test', () => {
    breakdown([
      { issue: 10, touches: ['src/app.ts'] },
      { issue: 11, touches: ['src/app.ts'] },
    ]);
    accept({
      kind: 'record',
      event: eventBuilders['order.decomposed']({
        batchId: '1-1',
        subOrders: [
          { issue: 10, repo: web },
          { issue: 11, repo: web, touches: ['src/b.ts'] },
        ],
        dependencies: [],
      }),
    });
    const { subOrders } = log.state();
    assert.equal(subOrders.get(10)?.touches, undefined);
    assert.deepStrictEqual(subOrders.get(11)?.touches, ['src/b.ts']);
  });
});

describe("a sub-order's touches on order.decomposed", () => {
  const ref = (touches: unknown) => SubOrderRef.safeParse({ issue: 10, repo: web, touches });
  const paths = (n: number) => Array.from({ length: n }, (_, i) => `src/f${i}.ts`);

  it('takes 1 to 20 relative paths', () => {
    assert.equal(ref(paths(1)).success, true);
    assert.equal(ref(paths(20)).success, true);
  });

  it('refuses none, more than 20, and a path that is not a relative path', () => {
    assert.equal(ref([]).success, false);
    assert.equal(ref(paths(21)).success, false);
    assert.equal(ref(['../x.ts']).success, false);
    assert.equal(ref(['./x.ts']).success, false);
    assert.equal(ref(['src/']).success, false);
  });
});
