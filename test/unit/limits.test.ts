// The limits on what the intake starts: a recipe's `concurrency` and the open-order limit.
// Recorded events and a fake listing, no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { formatStatus } from '../../src/cli/status.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import {
  createIntake,
  type IntakeNotice,
  type IntakeOptions,
  type TargetTracker,
} from '../../src/engine/intake.ts';
import type { Claimant, TargetIssue } from '../../src/engine/issue-claims.ts';
import {
  askingBatches,
  type Limits,
  limitLines,
  limitsOf,
  mayHold,
  openOrders,
  startTally,
  waitingOrders,
} from '../../src/engine/limits.ts';
import { hasSubOrdersLeft } from '../../src/engine/ranks.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { eventBuilders } from '../helpers/events.ts';
import { type FakeGitHub, fakeGitHub } from '../helpers/fake-github.ts';
import { createdOf } from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';
import { continueCommand, pauseCommand } from '../helpers/pause-commands.ts';
import { assertAllAsked, type Lookup, recordedRecipes } from '../helpers/shelf.ts';

const brewery = 'alice/brewery';
const web = 'acme/web';
const now = new Date('2026-10-26T09:00:00.000Z');
const alice: Claimant = { brewery, login: 'alice' };
const recipes = fakeRecipes({
  nip: { ...fakeRecipe({ steps: ['plan'] }), concurrency: 1 },
  half: fakeRecipe({ steps: ['plan'] }),
  // Two steps: an order whose plan ended is still brewing, with its implement scheduled.
  pair: fakeRecipe({ steps: ['plan', 'implement'] }),
  // A gate a person approves before the next step.
  gated: fakeRecipe({ steps: ['approval', 'implement'], actions: { approval: 'gate' } }),
  // A parallel group of two children.
  forked: fakeRecipe({ steps: ['review'], groups: { review: ['one', 'other'] } }),
});
const succeeded: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [] },
};
const unlimited: Limits = { openOrders: 20, recipe: (name) => recipes.find(name)?.concurrency };

const issue = (number: number, labels: readonly string[]): TargetIssue => ({
  number,
  state: 'open',
  pullRequest: false,
  labels,
  milestone: undefined,
  assignees: [],
  author: 'alice',
  created: createdOf(number),
  blockedBy: 0,
});

const fakeTracker = (issues: Record<string, TargetIssue[]>): TargetTracker => ({
  issues: async (repo) => issues[repo] ?? [],
  pullRequest: async () => 'open',
  labelsAdded: addedByAuthor((repo) => issues[repo]),
  blockers: blockersNotRead,
});

describe('the limits of a pass (ADR 0217)', () => {
  let store: EventStore;
  let log: CommandLog;
  let github: FakeGitHub;
  let notices: IntakeNotice[];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    github = fakeGitHub();
    notices = [];
  });
  afterEach(() => store.close());

  const intake = (issues: Record<string, TargetIssue[]>, options: Partial<IntakeOptions> = {}) =>
    createIntake({
      log,
      brewery,
      tracker: fakeTracker(issues),
      claims: github.host,
      claimant: alice,
      authors: ['alice'],
      repositories: [{ repo: web, alias: 'web', filter: { labels: ['foedrum'] } }],
      capacity: 5,
      limits: unlimited,
      clock: () => now,
      report: (notice) => notices.push(notice),
      ...options,
    });
  const accept = (command: Parameters<CommandLog['issue']>[0], at = now): void => {
    const decision = log.issue(command, at);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** Orders the Brewery issue `number` and routes it to `recipe`: it brews. */
  const brewing = (number: number, recipe: string): void => {
    const batchId = `${number}-1`;
    accept({ kind: 'order', batchId, order: { issue: number } });
    accept({
      kind: 'route',
      batchId,
      recipe,
      reason: `the label recipe:${recipe}`,
      source: 'label',
    });
  };
  /** Runs the one step of a brewing batch to its end: it goes on tap. */
  const onTap = (batchId: string): void => {
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        batchId,
        stepId: 'plan',
        attempt: 1,
      }),
    });
    accept({ kind: 'finish', batchId, stepId: 'plan', attempt: 1, ending: succeeded });
  };
  const lanes = () =>
    [...log.state().batches.values()].map(({ id, lane, recipe }) =>
      [id, lane.kind, recipe?.name].filter((part) => part !== undefined).join(' '),
    );
  const held = () => notices.filter((notice) => notice.kind === 'held');

  describe("a recipe's concurrency", () => {
    it('holds a second order of a recipe at its limit, and a later order of another recipe takes the slot', async () => {
      brewing(12, 'nip');
      const listed = {
        [brewery]: [
          issue(12, ['recipe:nip']),
          issue(13, ['recipe:nip']),
          issue(14, ['recipe:half']),
        ],
      };
      const pass = intake(listed);
      await pass.poll();
      await pass.poll();
      assert.deepStrictEqual(lanes(), ['12-1 brewing nip', '14-1 brewing half']);
      assert.deepStrictEqual(held(), [
        {
          kind: 'held',
          repo: brewery,
          issue: 13,
          reason: 'recipe nip brews its 1 at once (concurrency)',
        },
      ]);
    });

    it('orders the held issue at the next pass once the batch that held it is on tap', async () => {
      brewing(12, 'nip');
      const listed = { [brewery]: [issue(12, ['recipe:nip']), issue(13, ['recipe:nip'])] };
      const pass = intake(listed);
      await pass.poll();
      assert.deepStrictEqual(lanes(), ['12-1 brewing nip']);
      onTap('12-1');
      await pass.poll();
      assert.deepStrictEqual(lanes(), ['12-1 on_tap nip', '13-1 brewing nip']);
    });

    it('orders no more of a recipe than its limit in one pass, counting what it ordered before', async () => {
      const listed = { [brewery]: [issue(12, ['recipe:nip']), issue(13, ['recipe:nip'])] };
      await intake(listed).poll();
      assert.deepStrictEqual(lanes(), ['12-1 brewing nip']);
    });

    it("asks for the recipe limit of a sub-order with the sub-order's own repository", () => {
      brewing(1, 'half');
      accept({
        kind: 'record',
        event: eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [{ issue: 10, repo: 'acme/api' }],
          dependencies: [],
        }),
      });
      const lookups: Lookup[] = [];
      const two = [{ repo: web }, { repo: 'acme/api' }];
      const limits = limitsOf(20, recordedRecipes(recipes, lookups), two);
      startTally(log.state(), [issue(10, ['recipe:nip'])], limits).hold({
        order: { issue: 1 },
        created: createdOf(10),
        source: 0,
        subOrder: { issue: 10, parentBatchId: '1-1' },
      });
      assertAllAsked(lookups, { repo: 'acme/api' });
    });

    it('says when the base of a repository it walks cannot be read', async () => {
      accept({ kind: 'order', batchId: 'web-7', order: { issue: 7, repo: web } });
      accept({
        kind: 'record',
        event: eventBuilders['effect.applied']({ key: '["web-7","order.issue"]', result: 20 }),
      });
      const unread = new Error('the remote does not answer');
      let reads = 0;
      await intake(
        { [brewery]: [issue(20, ['recipe:half'])], [web]: [] },
        {
          limits: { ...unlimited, counts: () => true, repositories: [{ repo: web }] },
          // Only the walk's read fails: the route that follows reads the base again.
          baseOf: async () => {
            reads += 1;
            if (reads === 1) throw unread;
            return '1'.repeat(40);
          },
        },
      ).poll();
      assert.deepStrictEqual(
        notices.filter((notice) => notice.kind === 'failed'),
        [{ kind: 'failed', what: `reading the base of ${web}`, error: unread }],
      );
    });

    it('counts an Ordered batch the pass will route to the recipe', async () => {
      // A retry or a pass killed before it routed: 12-1 is Ordered, and its label says nip.
      accept({ kind: 'order', batchId: '12-1', order: { issue: 12 } });
      const listed = { [brewery]: [issue(12, ['recipe:nip']), issue(13, ['recipe:nip'])] };
      await intake(listed).poll();
      assert.deepStrictEqual(lanes(), ['12-1 brewing nip']);
    });

    it('does not route a claimed batch to a recipe at its limit, says so once, and it goes Stuck on routing at its deadline', async () => {
      brewing(12, 'nip');
      accept({ kind: 'order', batchId: 'web-7', order: { issue: 7, repo: web } });
      // The driver opened Brewery issue #20 as web-7's order.
      accept({
        kind: 'record',
        event: eventBuilders['effect.applied']({ key: '["web-7","order.issue"]', result: 20 }),
      });
      const before = log.state().batches.get('web-7')?.lane;
      const listed = {
        [brewery]: [issue(12, ['recipe:nip']), issue(20, ['recipe:nip'])],
        [web]: [],
      };
      const pass = intake(listed);
      await pass.poll();
      await pass.poll();
      assert.deepStrictEqual(log.state().batches.get('web-7')?.lane, before);
      assert.deepStrictEqual(
        notices.filter((notice) => notice.kind === 'unrouted'),
        [
          {
            kind: 'unrouted',
            batchId: 'web-7',
            reason: 'recipe nip brews its 1 at once (concurrency)',
          },
        ],
      );
      const routeBy = before?.kind === 'ordered' ? new Date(before.routeBy) : now;
      accept({ kind: 'unrouted', batchId: 'web-7' }, routeBy);
      assert.equal(log.state().batches.get('web-7')?.lane.kind, 'stuck');
    });

    it('routes the claimed batch at the next pass once the recipe has a free place', async () => {
      brewing(12, 'nip');
      accept({ kind: 'order', batchId: 'web-7', order: { issue: 7, repo: web } });
      accept({
        kind: 'record',
        event: eventBuilders['effect.applied']({ key: '["web-7","order.issue"]', result: 20 }),
      });
      const listed = { [brewery]: [issue(20, ['recipe:nip'])], [web]: [] };
      const pass = intake(listed);
      await pass.poll();
      assert.deepStrictEqual(lanes(), ['12-1 brewing nip', 'web-7 ordered']);
      onTap('12-1');
      await pass.poll();
      assert.deepStrictEqual(lanes(), ['12-1 on_tap nip', 'web-7 brewing nip']);
    });

    it("never holds a person's recipe for a Stuck batch: they mean it now", async () => {
      brewing(12, 'nip');
      accept({ kind: 'order', batchId: 'web-7', order: { issue: 7, repo: web } });
      accept({ kind: 'unrouted', batchId: 'web-7' }, new Date('2026-10-26T10:00:00.000Z'));
      accept({
        kind: 'recipe',
        batchId: 'web-7',
        recipe: 'nip',
        reason: 'needed today',
        by: 'alice',
        via: 'terminal',
      });
      await intake({ [brewery]: [issue(12, ['recipe:nip'])], [web]: [] }).poll();
      assert.deepStrictEqual(lanes(), ['12-1 brewing nip', 'web-7 brewing nip']);
    });

    it('holds a ready sub-order of a recipe at its limit', async () => {
      brewing(12, 'nip');
      brewing(1, 'half');
      accept({
        kind: 'record',
        event: eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [{ issue: 10, repo: web }],
          dependencies: [],
        }),
      });
      const listed = { [brewery]: [issue(1, ['recipe:half']), issue(10, ['recipe:nip'])] };
      await intake(listed).poll();
      assert.deepStrictEqual(lanes(), ['12-1 brewing nip', '1-1 brewing half']);
      // The notice names the sub-order, not its order.
      assert.deepStrictEqual(held(), [
        {
          kind: 'held',
          repo: brewery,
          issue: 10,
          reason: 'recipe nip brews its 1 at once (concurrency)',
        },
      ]);
    });

    it('routes one of two Ordered batches of a recipe at its limit in one pass, and holds the other', async () => {
      for (const [batchId, number, order] of [
        ['web-7', 7, 20],
        ['web-8', 8, 21],
      ] as const) {
        accept({ kind: 'order', batchId, order: { issue: number, repo: web } });
        accept({
          kind: 'record',
          event: eventBuilders['effect.applied']({
            key: `["${batchId}","order.issue"]`,
            result: order,
          }),
        });
      }
      const listed = {
        [brewery]: [issue(20, ['recipe:nip']), issue(21, ['recipe:nip'])],
        [web]: [],
      };
      await intake(listed).poll();
      assert.deepStrictEqual(lanes(), ['web-7 brewing nip', 'web-8 ordered']);
      assert.deepStrictEqual(
        notices.filter((notice) => notice.kind === 'unrouted'),
        [
          {
            kind: 'unrouted',
            batchId: 'web-8',
            reason: 'recipe nip brews its 1 at once (concurrency)',
          },
        ],
      );
    });
  });

  describe("a recipe's concurrency on the Brewery's default recipe (ADR 0449)", () => {
    const defaulting = { defaultRecipe: { name: 'nip' } };
    /** The claimed `batchId` of target issue `number`, whose unlabelled Brewery issue is `order`. */
    const claimed = (batchId: string, number: number, order: number): void => {
      accept({ kind: 'order', batchId, order: { issue: number, repo: web } });
      accept({
        kind: 'record',
        event: eventBuilders['effect.applied']({
          key: `["${batchId}","order.issue"]`,
          result: order,
        }),
      });
    };
    const unrouted = () => notices.filter((notice) => notice.kind === 'unrouted');

    it('does not route a claimed batch to a default recipe at its limit, says so once, and it goes Stuck on routing at its deadline', async () => {
      brewing(12, 'nip');
      claimed('web-7', 7, 20);
      const before = log.state().batches.get('web-7')?.lane;
      const listed = { [brewery]: [issue(12, ['recipe:nip']), issue(20, [])], [web]: [] };
      const pass = intake(listed, defaulting);
      await pass.poll();
      await pass.poll();
      assert.deepStrictEqual(log.state().batches.get('web-7')?.lane, before);
      assert.deepStrictEqual(unrouted(), [
        {
          kind: 'unrouted',
          batchId: 'web-7',
          reason: 'recipe nip brews its 1 at once (concurrency)',
        },
      ]);
      const routeBy = before?.kind === 'ordered' ? new Date(before.routeBy) : now;
      accept({ kind: 'unrouted', batchId: 'web-7' }, routeBy);
      assert.equal(log.state().batches.get('web-7')?.lane.kind, 'stuck');
    });

    it('routes the claimed batch to the default at the next pass once the recipe has a free place', async () => {
      brewing(12, 'nip');
      claimed('web-7', 7, 20);
      const pass = intake({ [brewery]: [issue(20, [])], [web]: [] }, defaulting);
      await pass.poll();
      assert.deepStrictEqual(lanes(), ['12-1 brewing nip', 'web-7 ordered']);
      onTap('12-1');
      await pass.poll();
      assert.deepStrictEqual(lanes(), ['12-1 on_tap nip', 'web-7 brewing nip']);
      assert.equal(log.state().batches.get('web-7')?.recipe?.source, 'router');
    });

    it('routes one of two claimed batches to a default recipe at its limit in one pass, and holds the other', async () => {
      claimed('web-7', 7, 20);
      claimed('web-8', 8, 21);
      await intake({ [brewery]: [issue(20, []), issue(21, [])], [web]: [] }, defaulting).poll();
      assert.deepStrictEqual(lanes(), ['web-7 brewing nip', 'web-8 ordered']);
      assert.deepStrictEqual(
        unrouted().map(({ batchId }) => batchId),
        ['web-8'],
      );
    });

    it('routes to a default recipe that has no limit while another recipe is at its own', async () => {
      brewing(12, 'nip');
      claimed('web-7', 7, 20);
      await intake(
        { [brewery]: [issue(20, [])], [web]: [] },
        { defaultRecipe: { name: 'half' } },
      ).poll();
      assert.deepStrictEqual(lanes(), ['12-1 brewing nip', 'web-7 brewing half']);
    });
  });

  describe('the open-order limit', () => {
    it('orders no fourth new order and claims no target issue, while a ready sub-order of an open order starts', async () => {
      brewing(1, 'half');
      brewing(2, 'half');
      brewing(3, 'half');
      accept({
        kind: 'record',
        event: eventBuilders['order.decomposed']({
          batchId: '1-1',
          subOrders: [{ issue: 10, repo: web }],
          dependencies: [],
        }),
      });
      const listed = {
        [brewery]: [
          issue(1, ['recipe:half']),
          issue(4, ['recipe:half']),
          issue(10, ['recipe:half']),
        ],
        [web]: [issue(7, ['foedrum'])],
      };
      const pass = intake(listed, { limits: { ...unlimited, openOrders: 3 } });
      await pass.poll();
      await pass.poll();
      assert.deepStrictEqual(lanes(), [
        '1-1 brewing half',
        '2-1 brewing half',
        '3-1 brewing half',
        '10-1 brewing half',
      ]);
      assert.equal(github.refs.size, 0);
      assert.deepStrictEqual(held(), [
        {
          kind: 'held',
          repo: brewery,
          issue: 4,
          reason: "3 orders are open, the Brewery's openOrders",
        },
        {
          kind: 'held',
          repo: web,
          issue: 7,
          reason: "3 orders are open, the Brewery's openOrders",
        },
      ]);
    });

    it('counts the new orders of the same pass', async () => {
      const listed = {
        [brewery]: [
          issue(1, ['recipe:half']),
          issue(2, ['recipe:half']),
          issue(3, ['recipe:half']),
        ],
      };
      await intake(listed, { limits: { ...unlimited, openOrders: 2 } }).poll();
      assert.deepStrictEqual(lanes(), ['1-1 brewing half', '2-1 brewing half']);
    });

    it('counts a target issue it claimed as a new order of the same pass', async () => {
      const listed = { [web]: [issue(7, ['foedrum']), issue(8, ['foedrum'])] };
      await intake(listed, { limits: { ...unlimited, openOrders: 1 } }).poll();
      assert.deepStrictEqual(lanes(), ['web-7 ordered']);
      assert.deepStrictEqual([...github.refs.keys()], [`${web}#7`]);
      assert.deepStrictEqual(held(), [
        { kind: 'held', repo: web, issue: 8, reason: "1 order is open, the Brewery's openOrders" },
      ]);
    });
  });

  describe('what an open order is (decided 2026-10-26)', () => {
    const decompose = (batchId: string, issues: readonly number[]): void =>
      accept({
        kind: 'record',
        event: eventBuilders['order.decomposed']({
          batchId,
          subOrders: issues.map((n) => ({ issue: n, repo: web })),
          dependencies: [],
        }),
      });
    const open = () => [...openOrders(log.state()).keys()];

    it('counts an order with a batch Ordered or Brewing', () => {
      accept({ kind: 'order', batchId: '1-1', order: { issue: 1 } });
      brewing(2, 'half');
      assert.deepStrictEqual(open(), ['#1', '#2']);
    });

    it('a Conditioning order holds no slot', () => {
      accept({ kind: 'order', batchId: '1-1', order: { issue: 1 } });
      accept({ kind: 'order', batchId: '2-1', order: { issue: 2 } });
      accept({ kind: 'wait', batchId: '1-1', on: { kind: 'sibling', batchId: '2-1' } });
      accept({ kind: 'cancel', batchId: '2-1', by: 'alice', via: 'terminal' });
      assert.equal(log.state().batches.get('1-1')?.lane.kind, 'conditioning');
      assert.deepStrictEqual(open(), []);
      assert.equal(mayHold(log.state()), false);
    });

    it('counts neither a stopped order, one Stuck on routing, nor a paused one with nothing running', () => {
      brewing(1, 'half');
      accept({ kind: 'pause', order: { issue: 1 }, by: 'alice', via: 'terminal' });
      brewing(2, 'half');
      accept({
        kind: 'record',
        event: eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: '2-1',
          stepId: 'plan',
          attempt: 1,
        }),
      });
      accept({ kind: 'stop', order: { issue: 2 }, by: 'alice', via: 'terminal' });
      accept({ kind: 'order', batchId: '3-1', order: { issue: 3 } });
      accept({ kind: 'unrouted', batchId: '3-1' }, new Date('2026-10-26T10:00:00.000Z'));
      assert.deepStrictEqual(
        [...log.state().batches.values()].map(({ lane }) => lane.kind),
        ['brewing', 'stuck', 'stuck'],
      );
      assert.deepStrictEqual(open(), []);
    });

    it('does not count an order on tap with its pull request open, nor a cancelled one', () => {
      brewing(1, 'half');
      onTap('1-1');
      accept({ kind: 'order', batchId: '2-1', order: { issue: 2 } });
      accept({ kind: 'cancel', batchId: '2-1', by: 'alice', via: 'terminal' });
      assert.deepStrictEqual(open(), []);
    });

    it('does not count a decomposed order on tap while a ready sub-order of its latest breakdown has no batch yet', () => {
      brewing(1, 'half');
      decompose('1-1', [10, 11]);
      onTap('1-1');
      assert.equal(hasSubOrdersLeft(log.state(), { issue: 1 }), true);
      assert.deepStrictEqual(open(), []);
    });

    it('lets status skip the limits while the only order has a sub-order left and nothing is under way', () => {
      brewing(1, 'half');
      decompose('1-1', [10]);
      onTap('1-1');
      assert.equal(mayHold(log.state()), false);
      assert.deepStrictEqual(limitLines(log.state(), { ...unlimited, openOrders: 1 }), []);
    });

    it('lets status skip the limits while no order is open', () => {
      brewing(1, 'half');
      onTap('1-1');
      assert.equal(mayHold(log.state()), false);
    });

    it("counts a sub-order's batch as its order's, and a claimed batch by its target issue", () => {
      brewing(1, 'half');
      decompose('1-1', [10]);
      onTap('1-1');
      accept({ kind: 'order', batchId: '10-1', order: { issue: 10 }, parentBatchId: '1-1' });
      accept({ kind: 'order', batchId: 'web-7', order: { issue: 7, repo: web } });
      assert.deepStrictEqual(open(), ['#1', `${web}#7`]);
    });

    it('does not count a cancelled order with sub-orders left', () => {
      accept({ kind: 'order', batchId: '1-1', order: { issue: 1 } });
      decompose('1-1', [10]);
      accept({ kind: 'cancel', batchId: '1-1', by: 'alice', via: 'terminal' });
      assert.deepStrictEqual(open(), []);
    });

    describe("a person's entry, a sub-order that touches only .claude/ (#1266)", () => {
      const brewed = { issue: 10, repo: web, touches: ['src/a.ts'] };
      const forPerson = { issue: 11, repo: web, touches: ['.claude/rules/demo.md'] };
      const decomposeInto = (batchId: string, subOrders: (typeof brewed)[]): void =>
        accept({
          kind: 'record',
          event: eventBuilders['order.decomposed']({ batchId, subOrders, dependencies: [] }),
        });

      it('is no sub-order left: an order on tap whose only sub-order is one holds no slot', () => {
        brewing(1, 'half');
        decomposeInto('1-1', [forPerson]);
        onTap('1-1');
        assert.deepStrictEqual(open(), []);
        assert.equal(mayHold(log.state()), false);
        assert.equal(hasSubOrdersLeft(log.state(), { issue: 1 }), false);
      });

      it('is no sub-order left once the order’s brewed sub-orders have their batches and none runs', () => {
        brewing(1, 'half');
        decomposeInto('1-1', [brewed, forPerson]);
        onTap('1-1');
        accept({ kind: 'order', batchId: '10-1', order: { issue: 10 }, parentBatchId: '1-1' });
        accept({
          kind: 'route',
          batchId: '10-1',
          recipe: 'half',
          reason: 'the plan',
          source: 'label',
        });
        onTap('10-1');
        assert.deepStrictEqual(open(), []);
        assert.equal(hasSubOrdersLeft(log.state(), { issue: 1 }), false);
      });

      it('is left beside one while a brewed sub-order has no batch yet, which holds no slot', () => {
        brewing(1, 'half');
        decomposeInto('1-1', [brewed, forPerson]);
        onTap('1-1');
        assert.equal(hasSubOrdersLeft(log.state(), { issue: 1 }), true);
        assert.deepStrictEqual(open(), []);
      });

      it('is a sub-order left when it touches a path that only starts like .claude/, which holds no slot', () => {
        brewing(1, 'half');
        decomposeInto('1-1', [{ ...forPerson, touches: ['.claude-plugin/plugin.json'] }]);
        onTap('1-1');
        assert.equal(hasSubOrdersLeft(log.state(), { issue: 1 }), true);
        assert.deepStrictEqual(open(), []);
      });
    });
  });

  describe('a paused order and the open-order limit (ADR 0464)', () => {
    const pause = (number?: number): void => accept(pauseCommand(number));
    const resume = (number?: number): void => accept(continueCommand(number));
    const start = (batchId: string): void =>
      accept({
        kind: 'record',
        event: eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          batchId,
          stepId: 'plan',
          attempt: 1,
        }),
      });
    const open = () => [...openOrders(log.state()).keys()];
    const decompose = (batchId: string, issues: readonly number[]): void =>
      accept({
        kind: 'record',
        event: eventBuilders['order.decomposed']({
          batchId,
          subOrders: issues.map((n) => ({ issue: n, repo: web })),
          dependencies: [],
        }),
      });
    const linesOf = (openLimit: number, from: CommandLog = log): string[] =>
      limitLines(from.state(), { ...unlimited, openOrders: openLimit });
    /** The orders the `open orders: n of m (...)` line names, sorted: their place in it is not the point. */
    const holders = (lines: readonly string[]): string[] => {
      const found = lines.map((line) =>
        /^open orders: \d+ of \d+ \(([^)]*)\); new orders wait$/.exec(line),
      );
      return (found.find((match) => match !== null)?.[1] ?? '').split(', ').filter(Boolean).sort();
    };
    /** The order numbers the lines that say an order waits for a slot name, in the order they name them. */
    const waiting = (lines: readonly string[]): string[] =>
      lines
        .filter((line) => /waits for a slot/.test(line))
        .flatMap((line) => [...line.matchAll(/#(\d+)/g)].map((match) => match[1] ?? ''));

    it('leaves the count while a pause holds it with nothing running', () => {
      brewing(1, 'half');
      brewing(2, 'half');
      pause(2);
      assert.deepStrictEqual(open(), ['#1']);
    });

    it('counts an order again once it continues below the limit: regression test', () => {
      brewing(1, 'half');
      pause(1);
      resume(1);
      assert.deepStrictEqual(open(), ['#1']);
      assert.deepStrictEqual(linesOf(2), []);
    });

    it('claims a new issue in the slot of a paused order that has nothing running', async () => {
      brewing(1, 'half');
      brewing(2, 'half');
      brewing(3, 'half');
      pause(3);
      const listed = { [brewery]: [issue(4, ['recipe:half'])] };
      await intake(listed, { limits: { ...unlimited, openOrders: 3 } }).poll();
      assert.deepStrictEqual(lanes(), [
        '1-1 brewing half',
        '2-1 brewing half',
        '3-1 brewing half',
        '4-1 brewing half',
      ]);
      assert.deepStrictEqual(held(), []);
    });

    it('claims no target issue in a slot while the whole Brewery is paused: regression test', async () => {
      brewing(1, 'half');
      brewing(2, 'half');
      brewing(3, 'half');
      pause();
      const listed = { [brewery]: [issue(4, ['recipe:half'])], [web]: [issue(7, ['foedrum'])] };
      await intake(listed, { limits: { ...unlimited, openOrders: 3 } }).poll();
      assert.deepStrictEqual(lanes(), ['1-1 brewing half', '2-1 brewing half', '3-1 brewing half']);
      assert.equal(github.refs.size, 0);
    });

    it('keeps the slot of a paused order while its attempt runs: regression test', () => {
      brewing(1, 'pair');
      brewing(2, 'pair');
      start('2-1');
      pause(2);
      assert.deepStrictEqual(open(), ['#1', '#2']);
    });

    it('frees the slot of a paused order once its running attempt ends', () => {
      brewing(1, 'pair');
      brewing(2, 'pair');
      start('2-1');
      pause(2);
      accept({ kind: 'finish', batchId: '2-1', stepId: 'plan', attempt: 1, ending: succeeded });
      assert.equal(log.state().batches.get('2-1')?.lane.kind, 'brewing');
      assert.deepStrictEqual(open(), ['#1']);
    });

    it("keeps an order's slot while an attempt of its sub-order runs, paused or not: regression test", () => {
      brewing(1, 'pair');
      decompose('1-1', [10]);
      accept({ kind: 'order', batchId: '10-1', order: { issue: 10 }, parentBatchId: '1-1' });
      accept({
        kind: 'route',
        batchId: '10-1',
        recipe: 'pair',
        reason: 'the label recipe:pair',
        source: 'label',
      });
      start('10-1');
      pause(1);
      assert.deepStrictEqual(open(), ['#1']);
    });

    it('frees the slot of a paused order that has sub-orders left and nothing running', () => {
      brewing(1, 'pair');
      decompose('1-1', [10, 11]);
      pause(1);
      assert.deepStrictEqual(open(), []);
    });

    it('gives a new issue the slot of an order Stuck on routing that nobody paused', async () => {
      accept({ kind: 'order', batchId: '1-1', order: { issue: 1 } });
      accept({ kind: 'unrouted', batchId: '1-1' }, new Date('2026-10-26T10:00:00.000Z'));
      assert.equal(log.state().batches.get('1-1')?.lane.kind, 'stuck');
      const listed = { [brewery]: [issue(2, ['recipe:half'])] };
      await intake(listed, { limits: { ...unlimited, openOrders: 1 } }).poll();
      assert.deepStrictEqual(lanes(), ['1-1 stuck', '2-1 brewing half']);
      assert.deepStrictEqual(open(), ['#2']);
      assert.deepStrictEqual(held(), []);
    });

    it('frees the slot of a Stuck order a person paused', () => {
      accept({ kind: 'order', batchId: '1-1', order: { issue: 1 } });
      accept({ kind: 'unrouted', batchId: '1-1' }, new Date('2026-10-26T10:00:00.000Z'));
      pause(1);
      assert.deepStrictEqual(open(), []);
    });

    describe('a continue at the limit', () => {
      /** Orders #4 and #5 first and pauses them, then fills the three slots with #1, #2 and #3. */
      const atTheLimit = (): void => {
        brewing(4, 'half');
        pause(4);
        brewing(5, 'half');
        pause(5);
        brewing(1, 'half');
        brewing(2, 'half');
        brewing(3, 'half');
      };

      it('is accepted and counts no slot for the order, which waits and says that pausing another order frees one', () => {
        atTheLimit();
        resume(4);
        const lines = linesOf(3);
        assert.deepStrictEqual(holders(lines), ['#1', '#2', '#3']);
        assert.deepStrictEqual(waiting(lines), ['4']);
        assert.match(lines.join('\n'), /pausing another order frees one/);
      });

      it('lists the orders that wait in the order they continued, not the order of their batches', () => {
        atTheLimit();
        resume(5);
        resume(4);
        assert.deepStrictEqual(waiting(linesOf(3)), ['5', '4']);
      });

      it('gives a slot that frees to the order that continued first, and a new issue none', async () => {
        atTheLimit();
        resume(5);
        resume(4);
        onTap('1-1');
        const lines = linesOf(3);
        assert.deepStrictEqual(holders(lines), ['#2', '#3', '#5']);
        assert.deepStrictEqual(waiting(lines), ['4']);
        const listed = { [brewery]: [issue(6, ['recipe:half'])] };
        await intake(listed, { limits: { ...unlimited, openOrders: 3 } }).poll();
        assert.equal(log.state().batches.has('6-1'), false);
        assert.deepStrictEqual(held(), [
          {
            kind: 'held',
            repo: brewery,
            issue: 6,
            reason: "3 orders are open, the Brewery's openOrders",
          },
        ]);
      });

      it('keeps who waits and in which order after a restart, from the same events', () => {
        atTheLimit();
        resume(5);
        resume(4);
        onTap('1-1');
        const restarted = createCommandLog({ store, recipes });
        const lines = linesOf(3, restarted);
        assert.deepStrictEqual(holders(lines), ['#2', '#3', '#5']);
        assert.deepStrictEqual(waiting(lines), ['4']);
        // The order that continued first takes the next slot too, whoever else restarted.
        onTap('2-1');
        const after = linesOf(3, createCommandLog({ store, recipes }));
        assert.deepStrictEqual(holders(after), ['#3', '#4', '#5']);
        assert.deepStrictEqual(waiting(after), []);
      });

      it('lets continue --all make the orders it continues wait in the order their batches were ordered', () => {
        brewing(7, 'half');
        brewing(5, 'half');
        brewing(6, 'half');
        pause();
        resume();
        const lines = linesOf(2);
        assert.deepStrictEqual(holders(lines), ['#5', '#7']);
        assert.deepStrictEqual(waiting(lines), ['6']);
        onTap('7-1');
        const after = linesOf(2);
        assert.deepStrictEqual(holders(after), ['#5', '#6']);
        assert.deepStrictEqual(waiting(after), []);
      });
    });

    describe('a continued order that has parts left', () => {
      /** Order #1 split into `parts`, its own batch on tap. */
      const splitOnTap = (
        parts: readonly { issue: number; touches?: string[] }[],
        dependencies: { subOrder: number; blockedBy: number; kind: 'code' | 'release' }[] = [],
      ): void => {
        brewing(1, 'half');
        accept({
          kind: 'record',
          event: eventBuilders['order.decomposed']({
            batchId: '1-1',
            subOrders: parts.map((part) => ({ ...part, repo: web })),
            dependencies,
          }),
        });
        onTap('1-1');
      };
      /** #11 waits for #10 as `kind` says; #10's batch is on tap. Both #1 and #2 continue, #1 first. */
      const waitsForEarlierPart = (kind: 'code' | 'release'): void => {
        splitOnTap([{ issue: 10 }, { issue: 11 }], [{ subOrder: 11, blockedBy: 10, kind }]);
        accept({ kind: 'order', batchId: '10-1', order: { issue: 10 }, parentBatchId: '1-1' });
        accept({
          kind: 'route',
          batchId: '10-1',
          recipe: 'half',
          reason: 'the plan',
          source: 'label',
        });
        onTap('10-1');
        brewing(2, 'half');
        // An order whose own batch is on tap is paused only with the whole Brewery.
        pause();
        resume();
      };
      const mergeFirstPart = (): void =>
        accept({
          kind: 'record',
          event: eventBuilders['pull_request.ended']({
            batchId: '10-1',
            pullRequest: 'https://github.com/acme/api/pull/7',
            state: 'merged',
          }),
        });
      const slotsOfOne = () => ({
        open: [...openOrders(log.state(), 1).keys()],
        waiting: [...waitingOrders(log.state(), 1).keys()],
      });
      const pollAtOne = async (numbers: readonly number[]): Promise<void> => {
        const listed = { [brewery]: numbers.map((n) => issue(n, ['recipe:half'])) };
        await intake(listed, { limits: { ...unlimited, openOrders: 1 } }).poll();
      };

      it('a ready part of a continued order still waits for a slot at the limit', async () => {
        splitOnTap([{ issue: 10 }]);
        pause();
        resume();
        brewing(2, 'half');
        await pollAtOne([1, 10]);
        assert.equal(log.state().batches.has('10-1'), false);
        assert.deepStrictEqual(held(), [
          {
            kind: 'held',
            repo: brewery,
            issue: 10,
            reason: "1 order is open, the Brewery's openOrders",
          },
        ]);
        // #2 goes to wait for a person, which frees its slot for the part.
        start('2-1');
        accept({
          kind: 'finish',
          batchId: '2-1',
          stepId: 'plan',
          attempt: 1,
          ending: { kind: 'failed', retryable: false, reason: 'tests fail' },
        });
        await pollAtOne([1, 10]);
        assert.equal(log.state().batches.get('10-1')?.lane.kind, 'brewing');
      });

      it('a continued order whose parts left wait for an earlier part holds up no continued order behind it', () => {
        waitsForEarlierPart('code');
        assert.deepStrictEqual(slotsOfOne(), { open: ['#2'], waiting: [] });
      });

      it('takes a merge without a release for no start of a part that waits for the release, and holds up no continued order behind it', () => {
        waitsForEarlierPart('release');
        mergeFirstPart();
        assert.deepStrictEqual(slotsOfOne(), { open: ['#2'], waiting: [] });
      });

      it('keeps its place ahead of the orders behind it once the code blocker of its part merged: regression test', () => {
        waitsForEarlierPart('code');
        mergeFirstPart();
        assert.deepStrictEqual(slotsOfOne(), { open: ['#1'], waiting: ['#2'] });
      });

      it("takes no slot when the only part left is a person's entry: regression test", async () => {
        splitOnTap([{ issue: 11, touches: ['.claude/rules/demo.md'] }]);
        pause();
        resume();
        await pollAtOne([3]);
        assert.equal(log.state().batches.get('3-1')?.lane.kind, 'brewing');
      });
    });

    describe('foedrum status', () => {
      it('names a paused order in no open-order line while nothing of it runs', () => {
        brewing(1, 'half');
        brewing(2, 'half');
        pause(2);
        assert.deepStrictEqual(linesOf(2), []);
        assert.deepStrictEqual(linesOf(1), ['open orders: 1 of 1 (#1); new orders wait']);
      });
    });
  });

  describe('an order holds a slot only while it is planned or built', () => {
    const open = () => [...openOrders(log.state()).keys()];
    const lane = (batchId: string) => log.state().batches.get(batchId)?.lane.kind;
    const start = (batchId: string, stepId = 'plan'): void =>
      accept({
        kind: 'record',
        event: eventBuilders['step.started']({
          at: '2026-10-15T12:00:00.000Z',
          batchId,
          stepId,
          attempt: 1,
        }),
      });
    /** Runs the first attempt of `stepId` of `batchId` to `ending`. */
    const ran = (batchId: string, ending: Ending, stepId = 'plan'): void => {
      start(batchId, stepId);
      accept({ kind: 'finish', batchId, stepId, attempt: 1, ending });
    };
    const failed: Ending = { kind: 'failed', retryable: false, reason: 'tests fail' };
    const awaitsEvaluation = (batchId: string, stepId = 'plan'): void =>
      accept({ kind: 'evaluation_wait', batchId, stepId, attempt: 1, waiting: true });
    /** `batchId` is broken down into `parts`; each `[one, other]` of `after` waits for a release. */
    const split = (
      batchId: string,
      parts: readonly { issue: number; touches?: string[] }[],
      after: readonly (readonly [number, number])[] = [],
    ): void =>
      accept({
        kind: 'record',
        event: eventBuilders['order.decomposed']({
          batchId,
          subOrders: parts.map((part) => ({ ...part, repo: web })),
          dependencies: after.map(([subOrder, blockedBy]) => ({
            subOrder,
            blockedBy,
            kind: 'release' as const,
          })),
        }),
      });
    /** Orders the sub-order `number` under `parentBatchId` and routes it: it brews. */
    const part = (number: number, parentBatchId = '1-1'): void => {
      const batchId = `${number}-1`;
      accept({ kind: 'order', batchId, order: { issue: number }, parentBatchId });
      accept({ kind: 'route', batchId, recipe: 'half', reason: 'the plan', source: 'label' });
    };
    const pollAt = async (
      openLimit: number,
      numbers: readonly number[],
      options: Partial<IntakeOptions> = {},
    ): Promise<void> => {
      const listed = { [brewery]: numbers.map((n) => issue(n, ['recipe:half'])) };
      await intake(listed, {
        limits: { ...unlimited, openOrders: openLimit },
        ...options,
      }).poll();
    };
    const linesAt = (openLimit: number, from: CommandLog = log): string[] =>
      limitLines(from.state(), { ...unlimited, openOrders: openLimit });

    it('an order whose plan waits for approval holds no slot, and a new order starts', async () => {
      brewing(1, 'gated');
      ran('1-1', succeeded, 'approval');
      assert.equal(lane('1-1'), 'stuck');
      await pollAt(1, [1, 2]);
      assert.deepStrictEqual(lanes(), ['1-1 stuck gated', '2-1 brewing half']);
      assert.deepStrictEqual(open(), ['#2']);
    });

    it('an approved plan goes on while the limit is full, and no new order starts until the open orders are below it', async () => {
      brewing(1, 'gated');
      ran('1-1', succeeded, 'approval');
      await pollAt(1, [1, 2]);
      assert.equal(lane('2-1'), 'brewing');

      accept({ kind: 'approve', batchId: '1-1', by: 'alice', via: 'terminal' });
      assert.equal(lane('1-1'), 'brewing');
      assert.deepStrictEqual(open().sort(), ['#1', '#2']);
      assert.deepStrictEqual([...waitingOrders(log.state(), 1).keys()], []);
      await pollAt(1, [1, 2, 3]);
      assert.equal(log.state().batches.has('3-1'), false);

      // One order is open, which is at the limit and not below it.
      onTap('2-1');
      await pollAt(1, [1, 2, 3]);
      assert.equal(log.state().batches.has('3-1'), false);

      ran('1-1', succeeded, 'implement');
      await pollAt(1, [1, 2, 3]);
      assert.equal(lane('3-1'), 'brewing');
    });

    it('an order that waits for an answer, on findings or after a failure holds no slot', () => {
      for (const number of [1, 2, 3, 4]) brewing(number, 'half');
      ran('1-1', {
        kind: 'needs_input',
        questions: [
          { q: 'Keep it?', options: ['yes', 'no'], recommended: 'yes', whyBlocking: 'It decides' },
        ],
      });
      ran('2-1', { kind: 'blocked', blockerKind: 'findings', summary: 'The plan leaves a gap' });
      ran('3-1', failed);
      assert.deepStrictEqual(['1-1', '2-1', '3-1'].map(lane), ['stuck', 'stuck', 'stuck']);
      assert.deepStrictEqual(open(), ['#4']);
    });

    it('a split order whose parts left wait for an earlier part holds no slot', async () => {
      brewing(1, 'half');
      split('1-1', [{ issue: 10 }, { issue: 11 }], [[11, 10]]);
      onTap('1-1');
      part(10);
      onTap('10-1');
      assert.deepStrictEqual(open(), []);
      await pollAt(1, [1, 3]);
      assert.equal(lane('3-1'), 'brewing');
    });

    it('a split order with one part brewing holds one slot', async () => {
      // #1: one part brewing, one Stuck, one waiting.
      brewing(1, 'half');
      split('1-1', [{ issue: 10 }, { issue: 11 }, { issue: 12 }], [[12, 10]]);
      onTap('1-1');
      part(10);
      part(11);
      ran('11-1', failed);
      // #2: its only part left waits.
      brewing(2, 'half');
      split('2-1', [{ issue: 20 }, { issue: 21 }], [[21, 20]]);
      onTap('2-1');
      part(20, '2-1');
      onTap('20-1');

      await pollAt(2, [3, 4]);
      assert.equal(lane('3-1'), 'brewing');
      assert.equal(log.state().batches.has('4-1'), false);
      assert.deepStrictEqual(open().sort(), ['#1', '#3']);
    });

    it('an order that waits for its evaluation issue holds no slot', async () => {
      // A finished step lies beside the one that waits.
      brewing(1, 'pair');
      ran('1-1', succeeded);
      start('1-1', 'implement');
      awaitsEvaluation('1-1', 'implement');
      assert.equal(lane('1-1'), 'brewing');
      assert.deepStrictEqual(open(), []);
      await pollAt(1, [1, 2]);
      assert.equal(lane('2-1'), 'brewing');
    });

    it('keeps the place in concurrency of a batch that waits for its evaluation issue: regression test', async () => {
      brewing(1, 'half');
      start('1-1');
      awaitsEvaluation('1-1');
      await pollAt(20, [1, 2], { capacity: 1 });
      assert.deepStrictEqual(lanes(), ['1-1 brewing half']);
    });

    it('holds its slot while one child of a parallel group runs, though the other waits for its evaluation issue: regression test', () => {
      brewing(1, 'forked');
      start('1-1', 'one');
      start('1-1', 'other');
      awaitsEvaluation('1-1', 'one');
      assert.deepStrictEqual(open(), ['#1']);
    });

    it('holds no slot while its one started attempt waits for its evaluation issue, beside a scheduled one: regression test', () => {
      brewing(1, 'forked');
      start('1-1', 'one');
      awaitsEvaluation('1-1', 'one');
      assert.equal(lane('1-1'), 'brewing');
      assert.deepStrictEqual(open(), []);
    });

    it('a part the walk starts makes its order count for a new order later in the same pass', async () => {
      // #2 waits for a person, and #1 is on tap with two ready parts: neither counts.
      brewing(2, 'half');
      ran('2-1', failed);
      brewing(1, 'half');
      split('1-1', [{ issue: 10 }, { issue: 11 }]);
      onTap('1-1');
      // Two parts of #1 count it once, so #3 takes the second slot and #4 finds none.
      await pollAt(2, [1, 10, 11, 3, 4]);
      assert.deepStrictEqual(lanes(), [
        '2-1 stuck half',
        '1-1 on_tap half',
        '10-1 brewing half',
        '11-1 brewing half',
        '3-1 brewing half',
      ]);
      assert.deepStrictEqual(held(), [
        {
          kind: 'held',
          repo: brewery,
          issue: 4,
          reason: "2 orders are open, the Brewery's openOrders",
        },
      ]);
    });

    it('starts a ready part while another order fills the limit, and holds a new order behind it: regression test', async () => {
      brewing(2, 'half');
      brewing(1, 'half');
      split('1-1', [{ issue: 10 }]);
      onTap('1-1');
      await pollAt(1, [1, 10, 3]);
      assert.equal(lane('10-1'), 'brewing');
      assert.equal(log.state().batches.has('3-1'), false);
    });

    it('adds nothing to the count when the walk starts a part of an order that already counts: regression test', async () => {
      brewing(1, 'half');
      split('1-1', [{ issue: 10 }, { issue: 11 }]);
      onTap('1-1');
      part(10);
      await pollAt(2, [1, 11, 3]);
      assert.equal(lane('11-1'), 'brewing');
      assert.equal(lane('3-1'), 'brewing');
    });

    it('status shows more open orders than the limit after a waiting order resumed', () => {
      brewing(1, 'half');
      ran('1-1', failed);
      brewing(2, 'half');
      assert.deepStrictEqual(linesAt(1), ['open orders: 1 of 1 (#2); new orders wait']);

      accept({ kind: 'retry', batchId: '1-1', by: 'alice', via: 'terminal' });
      const above = ['open orders: 2 of 1 (#1, #2); new orders wait'];
      assert.deepStrictEqual(linesAt(1), above);
      // A restart folds the same events to the same count.
      assert.deepStrictEqual(linesAt(1, createCommandLog({ store, recipes })), above);
    });

    it('status names a recipe at its limit, and counts no open order, while its only batch waits for its evaluation issue', () => {
      brewing(12, 'nip');
      start('12-1');
      awaitsEvaluation('12-1');
      assert.equal(mayHold(log.state()), true);
      assert.deepStrictEqual(linesAt(1), [
        'recipe nip: 1 of 1 at once (12-1); its next orders wait',
      ]);
    });

    it('status names no hold and counts no open order while a part whose touches another shares waits for its evaluation issue', () => {
      brewing(1, 'half');
      split('1-1', [
        { issue: 10, touches: ['src/app.ts'] },
        { issue: 11, touches: ['src/app.ts'] },
      ]);
      onTap('1-1');
      part(10);
      start('10-1');
      awaitsEvaluation('10-1');
      assert.equal(mayHold(log.state()), true);
      assert.deepStrictEqual(linesAt(1), []);
    });
  });

  describe("the Brewery's concurrency changed while the intake runs (#1758)", () => {
    const cancel = (batchId: string): void =>
      accept({ kind: 'cancel', batchId, by: 'alice', via: 'terminal' });
    const waiting = { [brewery]: [issue(3, ['recipe:half'])] };

    it('orders the issue the pass held at the next pass once the capacity is raised', async () => {
      brewing(1, 'half');
      brewing(2, 'half');
      const pass = intake(waiting, { capacity: 2 });
      await pass.poll();
      assert.deepStrictEqual(lanes(), ['1-1 brewing half', '2-1 brewing half']);
      // A changed count reaches the intake as a new one over the same store.
      await intake(waiting, { capacity: 3 }).poll();
      assert.deepStrictEqual(lanes(), ['1-1 brewing half', '2-1 brewing half', '3-1 brewing half']);
    });

    it('stops no batch when the capacity is lowered, and orders nothing until fewer brew than the new count', async () => {
      brewing(1, 'half');
      brewing(2, 'half');
      const pass = intake(waiting, { capacity: 2 });
      await pass.poll();
      assert.deepStrictEqual(lanes(), ['1-1 brewing half', '2-1 brewing half']);
      cancel('1-1');
      await pass.poll();
      // One brews, and the new count is 2: a place is free, so the issue is ordered.
      assert.deepStrictEqual(lanes(), [
        '1-1 cancelled half',
        '2-1 brewing half',
        '3-1 brewing half',
      ]);
    });

    it('holds the issue while as many brew as the lowered capacity, and orders it once one is left fewer', async () => {
      brewing(1, 'half');
      brewing(2, 'half');
      const pass = intake(waiting, { capacity: 1 });
      await pass.poll();
      assert.deepStrictEqual(lanes(), ['1-1 brewing half', '2-1 brewing half']);
      cancel('1-1');
      await pass.poll();
      // One still brews, and the new count is 1: nothing starts.
      assert.deepStrictEqual(lanes(), ['1-1 cancelled half', '2-1 brewing half']);
      cancel('2-1');
      await pass.poll();
      assert.deepStrictEqual(lanes(), [
        '1-1 cancelled half',
        '2-1 cancelled half',
        '3-1 brewing half',
      ]);
    });

    it('refuses to make an intake whose capacity is no whole number of batches', () => {
      assert.throws(() => intake(waiting, { capacity: 2.5 }), RangeError);
      assert.throws(() => intake(waiting, { capacity: -1 }), RangeError);
    });
  });

  describe('foedrum status (the issue\'s "See it")', () => {
    // Made in each test: a throw at the describe would fail the whole suite before it runs.
    const limitsNow = () => limitsOf(3, recipes);

    it('has status read the files of one batch of each recipe that brews', () => {
      brewing(12, 'nip');
      brewing(13, 'nip');

      assert.deepStrictEqual(askingBatches(log.state(), limitsNow()), ['12-1']);
    });

    it('says why a second order of a recipe at its concurrency of 1 waits', async () => {
      brewing(12, 'nip');
      const listed = { [brewery]: [issue(12, ['recipe:nip']), issue(13, ['recipe:nip'])] };
      await intake(listed, { limits: limitsNow() }).poll();
      const state = log.state();
      const lines = limitLines(state, limitsNow());
      assert.deepStrictEqual(lines, ['recipe nip: 1 of 1 at once (12-1); its next orders wait']);
      assert.match(
        formatStatus(state, [], new Map(), lines),
        /^recipe nip: 1 of 1 at once \(12-1\); its next orders wait\n\n1 batch\n/,
      );
    });

    it('names the open orders once the open-order limit is reached, by their status names', () => {
      brewing(1, 'half');
      brewing(2, 'half');
      accept({ kind: 'order', batchId: 'web-7', order: { issue: 7, repo: web } });
      accept({
        kind: 'record',
        event: eventBuilders['effect.applied']({ key: '["web-7","order.issue"]', result: 20 }),
      });
      assert.deepStrictEqual(limitLines(log.state(), limitsNow()), [
        'open orders: 3 of 3 (#1, #2, #20 (web#7)); new orders wait',
      ]);
    });

    it('prints nothing while no limit holds, and the board as before', () => {
      brewing(12, 'half');
      const state = log.state();
      assert.deepStrictEqual(limitLines(state, limitsNow()), []);
      assert.equal(formatStatus(state, [], new Map(), []), formatStatus(state));
    });

    it('takes a recipe without concurrency for one with no limit of its own', () => {
      assert.equal(limitsNow().recipe('half'), undefined);
      assert.equal(limitsNow().recipe('nip'), 1);
      assert.equal(limitsNow().recipe('gone'), undefined);
      assert.equal(limitsNow().openOrders, 3);
    });
  });
});
