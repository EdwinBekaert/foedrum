// When a batch on tap under a pause says its fix round waits, and where the pause and that line
// show: the line follows what the supervisor would start once nothing holds it, and every surface
// that reads the recipes is given them (#2042).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type CliContext, runCli } from '../../src/cli/run.ts';
import { formatOrderStatus, formatStatus, statusRow } from '../../src/cli/status.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import type { Recipes } from '../../src/engine/recipes.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { type StatusComments, statusEffects } from '../../src/engine/status-comment.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  checksFinished,
  firstHead,
  fixPullRequest,
  openedOnTap,
} from '../helpers/open-pull-request.ts';
import { windDownStarted } from '../helpers/wind-down.ts';

const now = new Date('2026-12-19T19:00:00.000Z');
const waits = 'fix round waits: paused, `foedrum continue #100` lets it run';
const pauseOfAll = eventBuilders['order.paused']({ by: 'ann', via: 'terminal', why: 'release' });
/** b1 on tap with its pull request, then a pause of the whole Brewery and a failed check. */
const heldEvents: Event[] = [...openedOnTap('b1'), pauseOfAll, checksFinished('b1', firstHead)];
const pausedOrder = eventBuilders['order.paused']({
  order: { issue: 100 },
  by: 'ann',
  via: 'terminal',
});
const orderHeld = (...more: Event[]): State => {
  const opened = openedOnTap('b1');
  return fold([...opened.slice(0, -1), pausedOrder, ...opened.slice(-1), ...more]);
};
const recipesWith = (routes: Record<string, Record<string, string>>): Recipes =>
  fakeRecipes({
    ale: fakeRecipe({
      steps: ['plan', 'open'],
      actions: { open: 'openPullRequest' },
      routes,
    }),
  });
const withWayBack = () => recipesWith({ open: { pull_request: 'plan' } });
const noWayBack = () => recipesWith({});
const detailOf = (state: State, recipes?: () => Recipes): string => {
  const batch = state.batches.get('b1') ?? assert.fail('b1 is ordered');
  return statusRow(state, batch, new Map(), now, undefined, recipes)[3] ?? '';
};

describe('a paused batch on tap: whether its fix round is said to wait (#2042)', () => {
  it('says it waits where its recipe has a way back from the pull request', () => {
    const detail = detailOf(orderHeld(checksFinished('b1', firstHead)), withWayBack);
    assert.ok(detail.includes(waits), detail);
  });

  it('says only paused where its recipe has no way back, so no fix round would start', () => {
    const detail = detailOf(orderHeld(checksFinished('b1', firstHead)), noWayBack);
    assert.match(detail, /paused by ann/);
    assert.doesNotMatch(detail, /fix round waits/);
  });

  it('says only paused where the Brewery no longer has its recipe', () => {
    const detail = detailOf(orderHeld(checksFinished('b1', firstHead)), () => fakeRecipes({}));
    assert.match(detail, /paused by ann/);
    assert.doesNotMatch(detail, /fix round waits/);
  });

  it('says it waits while the recipes do not load', () => {
    const detail = detailOf(orderHeld(checksFinished('b1', firstHead)), () => {
      throw new Error('bad recipe');
    });
    assert.ok(detail.includes(waits), detail);
  });

  it('says only paused for checks that never ran the tests, which run again with no round', () => {
    const never = checksFinished('b1', firstHead, [
      {
        name: 'ci / test',
        kind: 'check_run',
        conclusion: 'startup_failure',
        url: 'https://github.com/acme/api/actions/runs/1/job/2',
      },
    ]);
    const detail = detailOf(orderHeld(never));
    assert.match(detail, /paused by ann/);
    assert.doesNotMatch(detail, /fix round waits/);
  });

  it('says it runs at the next serve while the Brewery also winds down', () => {
    const detail = detailOf(orderHeld(windDownStarted(), checksFinished('b1', firstHead)));
    assert.ok(detail.includes(`${waits} at the next serve`), detail);
  });

  it("names the order to continue for a sub-order's batch, whose own continue is refused", () => {
    const state = fold(heldEvents);
    const ofOrder: State = {
      ...state,
      pauses: {
        orders: new Map([['#90', { by: 'ann', via: 'terminal' }]]),
      },
      subOrders: new Map([
        [100, { order: 90, issue: 100, repo: 'acme/api', batchIds: ['b1'], cancelled: false }],
      ]),
    };
    const detail = detailOf(ofOrder);
    assert.ok(detail.includes('`foedrum continue #90` lets it run'), detail);
  });

  it("names a target repository's issue by its alias, though a sub-order has its number", () => {
    const state = fold([...openedOnTap('web-100'), checksFinished('web-100', firstHead)]);
    const brewed = state.batches.get('web-100') ?? assert.fail('web-100 is ordered');
    const claimed = { ...brewed, repo: 'acme/api' };
    const held: State = {
      ...state,
      pauses: { orders: new Map([['acme/api#100', { by: 'ann', via: 'terminal' }]]) },
      subOrders: new Map([
        [100, { order: 90, issue: 100, repo: 'acme/api', batchIds: [], cancelled: false }],
      ]),
    };
    const detail = statusRow(held, claimed, new Map(), now)[3] ?? '';
    assert.ok(detail.includes('`foedrum continue web#100` lets it run'), detail);
  });

  it('says no pause once the pull request merged, under a pause of the whole Brewery', () => {
    const state = fold([
      ...openedOnTap('b1'),
      pauseOfAll,
      eventBuilders['pull_request.ended']({
        batchId: 'b1',
        pullRequest: fixPullRequest,
        state: 'merged',
      }),
    ]);
    assert.doesNotMatch(detailOf(state), /paused/);
  });
});

describe('a paused batch on tap: the surfaces that are given the recipes (#2042)', () => {
  const state = fold(heldEvents);

  it('takes them in the board of foedrum status and of foedrum status <order>', () => {
    const batches = [...state.batches.values()];
    for (const [recipes, said] of [
      [withWayBack, true],
      [noWayBack, false],
    ] as const) {
      const board = formatStatus(
        state,
        [],
        new Map(),
        [],
        now,
        undefined,
        undefined,
        false,
        recipes,
      );
      assert.equal(board.includes('fix round waits'), said, board);
      const ofOrder = formatOrderStatus(state, batches, new Map(), recipes);
      assert.equal(ofOrder.includes('fix round waits'), said, ofOrder);
    }
  });

  const context = (recipes: () => Recipes): CliContext => {
    const store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of heldEvents) tx.append(event);
    });
    const unused = () => assert.fail('not read by status');
    const opened: EventStore = { ...store, serveSeen: () => now };
    return {
      cwd: '/work/brewery',
      gatherDoctorFacts: unused,
      openStore: () => opened,
      openWritableStore: () => undefined,
      recipes,
      brewers: unused,
      lenses: unused,
      user: () => 'ada',
      surface: 'terminal',
      now: () => now,
      zone: () => 'UTC',
      readKeptBranches: unused,
      resolveRewindCommits: unused,
      config: unused,
      claims: unused,
      queue: unused,
      serve: unused,
      brew: unused,
      watch: unused,
      resume: unused,
      applyEffects: async () => [],
      driverRuns: () => true,
      setupProblems: async () => [],
      init: unused,
      version: unused,
      env: {},
    };
  };

  for (const argv of [['status'], ['status', '100']]) {
    it(`hands them on from \`foedrum ${argv.join(' ')}\``, async () => {
      const shown = await runCli(argv, context(withWayBack));
      assert.match(shown.stdout, /fix round waits/);
      const hidden = await runCli(argv, context(noWayBack));
      assert.match(hidden.stdout, /paused by ann/);
      assert.doesNotMatch(hidden.stdout, /fix round waits/);
    });
  }

  it('shows the pause in the status comment of the batch on tap', async () => {
    const bodies: string[] = [];
    const comments: StatusComments = {
      find: async () => undefined,
      read: async () => undefined,
      create: async (_repo, _issue, body) => bodies.push(body),
      edit: async () => 'gone',
    };
    const status = statusEffects({
      brewery: 'acme/brewery',
      comments,
      recipes: withWayBack(),
      clock: () => now,
    });
    const [key] = status.due(state, 'b1');
    assert.ok(key !== undefined, 'a status revision is due');
    await status.target.apply(effectKey.encode(key));
    assert.match(bodies[0] ?? '', /\*\*Paused\*\* by a person \(terminal\): release/);
  });
});
