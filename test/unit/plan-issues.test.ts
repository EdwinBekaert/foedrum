// An approved plan as Brewery sub-issues: the driver applies each issue, its place under
// the order and its "blocked by" links through the ledger, once, also after a kill, and records
// `order.decomposed` after the last; the GitHub adapter against the fake GitHub API.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import {
  type Driver,
  type DriverEffects,
  type DriverNotice,
  openDriver,
} from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { combineEffects } from '../../src/engine/effects.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createIntake } from '../../src/engine/intake.ts';
import { allSubIssues } from '../../src/engine/plan-applied.ts';
import { PLAN_HEADING, planEffects } from '../../src/engine/plan-comment.ts';
import { openedSubIssues, planIssueEffects } from '../../src/engine/plan-issues.ts';
import { readySubOrders } from '../../src/engine/ready-set.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { type StatusComments, statusEffects } from '../../src/engine/status-comment.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { githubSubIssues } from '../../src/github/sub-issues.ts';
import { githubTargetTracker } from '../../src/github/tracker.ts';
import type { PlannedSubOrder, PlanReport } from '../../src/schemas/plan.ts';
import { blockerIssue, githubReadsOf } from '../helpers/blocked-approval.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { type FakeGitHubApi, fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const brewery = 'alice/brewery';
const login = 'alice';
const at = new Date('2026-10-31T09:00:00.000Z');
/** When a batch is ordered: before every later command and every pass, which are at `at`. */
const orderedAt = new Date('2026-10-31T07:00:00.000Z');

const subOrder = (id: string, more: Partial<PlannedSubOrder> = {}): PlannedSubOrder => ({
  id,
  title: `Build ${id}`,
  repo: 'acme/api',
  size: { lines: 300, mechanism: 'one endpoint' },
  doneWhen: [`${id} answers 200`],
  touches: [{ path: `src/${id}.ts` }],
  dependencies: [],
  recipe: 'tdd',
  why: 'a test can pin it',
  ready: true,
  ...more,
});

/** Three sub-orders: `ui` waits for `api`'s code, `cli` for its release and needs refining. */
const three: PlanReport = {
  subOrders: [
    subOrder('api'),
    subOrder('ui', {
      repo: 'acme/web',
      dependencies: [{ on: 'api', kind: 'code' }],
      recipe: 'docs',
    }),
    subOrder('cli', {
      dependencies: [{ on: 'api', kind: 'release' }],
      ready: false,
      refinement: 'the flags are open',
    }),
  ],
};

const planned = (plan: PlanReport): Ending => ({
  kind: 'succeeded',
  // Through JSON, as the event log keeps an outcome.
  output: JSON.parse(
    JSON.stringify({ status: 'done', summary: 'A plan', assumptions: [], ...plan }),
  ),
});

/**
 * A `fetch` over the fake API that answers the `n`th request `matches` picks with `answer`, after it
 * landed, or with it alone when it `lands` not.
 */
const losing = (
  api: FakeGitHubApi,
  matches: (method: string, path: string) => boolean,
  n: number,
  answer: () => Response = () => {
    throw new Error('killed before the answer came');
  },
  lands = true,
): typeof globalThis.fetch => {
  let seen = 0;
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const { pathname } = new URL(String(input));
    const picked = matches(init.method ?? 'GET', pathname) && ++seen === n;
    if (picked && !lands) return answer();
    const response = await api.fetch(input, init);
    return picked ? answer() : response;
  }) as typeof globalThis.fetch;
};

describe('planIssueEffects (ADR 0285)', () => {
  const recipes = fakeRecipes({
    // One plan step and no pull request: its plan waits for review.
    pale: fakeRecipe({ steps: ['plan'], pullRequests: [] }),
    half: fakeRecipe({ steps: ['build'] }),
    // A stocktake ends in its walk-through, whose plan waits for review as a plan step's does.
    stocktake: fakeRecipe({ steps: ['walk-through'], pullRequests: [] }),
  });
  let store: EventStore;
  let log: CommandLog;
  let api: FakeGitHubApi;
  let notices: DriverNotice[];
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    api = fakeGitHubApi({
      login,
      issues: {
        [brewery]: [{ number: 7, labels: ['recipe:pale'], author: login, title: 'Order' }],
      },
    });
    notices = [];
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const open = async (
    fetch: typeof globalThis.fetch = api.fetch,
    comments?: StatusComments,
    unreadable: () => boolean = () => false,
  ): Promise<Driver> => {
    const client = createGitHubClient({ exec: ghOver(fetch).exec });
    const opening = planIssueEffects({ subIssues: githubSubIssues({ client, brewery, login }) });
    const planIssues: DriverEffects = {
      ...opening,
      due: (state, batchId) => {
        if (unreadable()) throw new Error('the plan could not be read');
        return opening.due(state, batchId);
      },
    };
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => at,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects:
        comments === undefined
          ? planIssues
          : combineEffects(
              planIssues,
              statusEffects({ brewery, comments, recipes, clock: () => at }),
              planEffects({ brewery, comments }),
            ),
      report: (notice) => notices.push(notice),
    });
    drivers.push(driver);
    return driver;
  };
  const issue = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(
      command,
      'kind' in command && command.kind === 'order' ? orderedAt : at,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** Order 7 planned as `three`, and the plan approved: the batch is on tap. */
  const approved = (): void => {
    issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
    issue({ kind: 'route', batchId: '7-1', recipe: 'pale', reason: 'label', source: 'label' });
    const ref = { batchId: '7-1', stepId: 'plan', attempt: 1 };
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    issue({ kind: 'finish', ...ref, ending: planned(three) });
    issue({ kind: 'approve', batchId: '7-1', by: 'grace', via: 'terminal' });
    assert.equal(log.state().batches.get('7-1')?.lane.kind, 'on_tap');
  };
  const opened = () =>
    api.issues[brewery]
      ?.filter(({ number }) => number !== 7)
      .map(({ number, title, labels, blockedBy }) => ({ number, title, labels, blockedBy }));
  const posts = (path: string) =>
    api.requests.filter((request) => request === `POST /repos/alice/brewery/${path}`).length;
  const failed = () => notices.filter(({ kind }) => kind === 'effect_failed');
  /** The line of a sub-issue's body that names the id its records take. */
  const adrLine = (id: string): string =>
    `- ADR id \`${id}\`: a new record of this sub-order is \`docs/adr/${id}-<slug>.md\`, titled \`# ${id}. <title>\``;
  const lines = (number: number): string[] => (api.issue(brewery, number)?.body ?? '').split('\n');
  /** What a whole run leaves on GitHub: three issues under order 7, each with its labels and links. */
  const created = [
    {
      number: 8,
      title: 'Build api',
      labels: ['foedrum:sub-order', 'recipe:tdd'],
      blockedBy: undefined,
    },
    { number: 9, title: 'Build ui', labels: ['foedrum:sub-order', 'recipe:docs'], blockedBy: [8] },
    {
      number: 10,
      title: 'Build cli',
      labels: ['foedrum:sub-order', 'recipe:tdd', 'needs-refinement'],
      blockedBy: [8],
    },
  ];

  it('creates three Brewery sub-issues of an approved plan with their labels and "blocked by" links, once', async () => {
    approved();
    const driver = await open();
    await driver.applyEffects();
    await driver.applyEffects();
    assert.deepStrictEqual(failed(), []);
    assert.deepStrictEqual(opened(), created);
    assert.deepStrictEqual(api.issue(brewery, 7)?.subIssues, [8, 9, 10]);
    assert.equal(posts('issues'), 3);
    assert.equal(posts('issues/7/sub_issues'), 3);
    assert.deepStrictEqual(openedSubIssues(log.state(), '7-1'), [
      { id: 'api', number: 8 },
      { id: 'ui', number: 9 },
      { id: 'cli', number: 10 },
    ]);
  });

  it('searches for each sub-issue among the items updated since the batch was ordered', async () => {
    approved();
    const since: (string | null)[] = [];
    const watched = (async (input: string | URL | Request, init: RequestInit = {}) => {
      const { pathname, searchParams } = new URL(String(input));
      if ((init.method ?? 'GET') === 'GET' && pathname === '/repos/alice/brewery/issues') {
        since.push(searchParams.get('since'));
      }
      return api.fetch(input, init);
    }) as typeof globalThis.fetch;
    await (await open(watched)).applyEffects();
    assert.deepStrictEqual(opened(), created);
    // An hour before the batch's order at 07:00, as the search leaves for a clock apart from GitHub's.
    assert.deepStrictEqual(since, Array(3).fill('2026-10-31T06:00:00Z'));
  });

  it('creates nothing twice after a kill between two effects, and the next run finishes the rest', async () => {
    approved();
    const isOpen = (method: string, path: string) =>
      method === 'POST' && path === '/repos/alice/brewery/issues';
    // The second issue lands on GitHub, and the run is killed before its answer comes.
    const first = await open(losing(api, isOpen, 2));
    await first.applyEffects();
    assert.equal(failed().length, 1);
    assert.equal(api.issues[brewery]?.length, 3);
    assert.deepStrictEqual(log.state().orders.get(7)?.subOrders, []);
    for (const driver of drivers.splice(0)) driver.close();
    const second = await open();
    await second.applyEffects();
    assert.equal(failed().length, 1);
    assert.deepStrictEqual(opened(), created);
    assert.deepStrictEqual(api.issue(brewery, 7)?.subIssues, [8, 9, 10]);
    assert.equal(posts('issues'), 3);
  });

  it("reads back a repeated sub-issue add that GitHub refuses with 422 from the order's list, not failed", async () => {
    approved();
    const isAdd = (method: string, path: string) =>
      method === 'POST' && path === '/repos/alice/brewery/issues/7/sub_issues';
    // The add lands, and the answer the run gets is the refusal of a repeat.
    const refusal = () =>
      new Response(
        JSON.stringify({
          message:
            'An error occurred while adding the sub-issue to the parent issue. Issue may not contain duplicate sub-issues and Sub issue may only have one parent',
        }),
        { status: 422, headers: { 'content-type': 'application/json' } },
      );
    const driver = await open(losing(api, isAdd, 1, refusal));
    await driver.applyEffects();
    assert.deepStrictEqual(failed(), []);
    assert.deepStrictEqual(api.issue(brewery, 7)?.subIssues, [8, 9, 10]);
    assert.deepStrictEqual(log.state().orders.get(7)?.subOrders, [8, 9, 10]);
  });

  it("records order.decomposed after the last effect, and the ready set leaves a code blocker to the Brewery issue's links", async () => {
    approved();
    // The last "blocked by" link fails and does not land: nothing is decomposed yet.
    const isLink = (method: string, path: string) =>
      method === 'POST' && path.endsWith('/dependencies/blocked_by');
    const serverError = () => new Response('{"message":"Server Error"}', { status: 500 });
    const first = await open(losing(api, isLink, 2, serverError, false));
    await first.applyEffects();
    assert.equal(failed().length, 1);
    assert.deepStrictEqual(log.state().orders.get(7)?.subOrders, []);
    assert.deepStrictEqual(readySubOrders(log.state()), []);
    for (const driver of drivers.splice(0)) driver.close();
    await (await open()).applyEffects();
    const order = log.state().orders.get(7);
    assert.deepStrictEqual(order?.subOrders, [8, 9, 10]);
    assert.deepStrictEqual(order?.dependencies, [
      { subOrder: 9, blockedBy: 8, kind: 'code' },
      { subOrder: 10, blockedBy: 8, kind: 'release' },
    ]);
    assert.deepStrictEqual(log.state().subOrders.get(9)?.repo, 'acme/web');
    // #9 waits on #8's code in the plan's record, which no longer holds it; #10 waits for #8's release.
    assert.deepStrictEqual(readySubOrders(log.state()), [
      {
        order: 7,
        issue: 8,
        parentBatchId: '7-1',
        plan: { batchId: '7-1', stepId: 'plan', attempt: 1, entry: 'api' },
      },
      {
        order: 7,
        issue: 9,
        parentBatchId: '7-1',
        plan: { batchId: '7-1', stepId: 'plan', attempt: 1, entry: 'ui' },
      },
    ]);
  });

  it("never orders an approved plan's sub-issue as an order of its own before its breakdown is recorded", async () => {
    approved();
    // The last "blocked by" link fails and does not land: the breakdown waits for it.
    const isLink = (method: string, path: string) =>
      method === 'POST' && path.endsWith('/dependencies/blocked_by');
    const serverError = () => new Response('{"message":"Server Error"}', { status: 500 });
    await (await open(losing(api, isLink, 2, serverError, false))).applyEffects();
    assert.deepStrictEqual(api.issue(brewery, 7)?.subIssues, [8, 9, 10]);
    assert.deepStrictEqual(log.state().orders.get(7)?.subOrders, []);
    // An intake pass of a Brewery whose own login is allow-listed, between the issues and the event.
    const client = createGitHubClient({ exec: ghOver(api.fetch).exec });
    await createIntake({
      log,
      brewery,
      tracker: githubTargetTracker(createGitHubReads(client)),
      claims: fakeGitHub().host,
      claimant: { brewery, login },
      authors: [login],
      repositories: [],
      capacity: 5,
      clock: () => at,
    }).poll();
    assert.deepStrictEqual([...log.state().batches.keys()], ['7-1']);
  });

  it("records the breakdown once, and applies no claimed order's or sub-order's approved plan: regression test", async () => {
    const planAndApprove = (batchId: string, order: { issue: number; repo?: string }) => {
      issue({ kind: 'order', batchId, order });
      issue({ kind: 'route', batchId, recipe: 'pale', reason: 'label', source: 'label' });
      const ref = { batchId, stepId: 'plan', attempt: 1 };
      issue({
        kind: 'record',
        event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
      });
      issue({ kind: 'finish', ...ref, ending: planned(three) });
      issue({ kind: 'approve', batchId, by: 'grace', via: 'terminal' });
    };
    approved();
    const driver = await open();
    await driver.applyEffects();
    await driver.applyEffects();
    const breakdowns = () =>
      store.eventsAfter(0).filter(({ event }) => event.type === 'order.decomposed').length;
    assert.equal(breakdowns(), 1);
    const opened = posts('issues');
    // A claimed issue's batch, and a sub-order's own batch, each with an approved plan.
    planAndApprove('web-3', { issue: 3, repo: 'acme/web' });
    planAndApprove('8-1', { issue: 8 });
    assert.equal(log.state().batches.get('8-1')?.lane.kind, 'on_tap');
    await driver.applyEffects();
    assert.equal(posts('issues'), opened);
    assert.equal(breakdowns(), 1);
    assert.deepStrictEqual(failed(), []);
  });

  it('writes what each sub-issue builds, and leaves out a text that looks like a secret, naming only the opened ones until all are: regression test', async () => {
    // Built at run time, so no scanner takes this file for one that holds a token.
    const token = ['ghp', 'A1b2'.repeat(9)].join('_');
    const secret: PlanReport = {
      subOrders: [subOrder('api', { title: token }), ...three.subOrders.slice(1)],
    };
    issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
    issue({ kind: 'route', batchId: '7-1', recipe: 'pale', reason: 'label', source: 'label' });
    const ref = { batchId: '7-1', stepId: 'plan', attempt: 1 };
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    issue({ kind: 'finish', ...ref, ending: planned(secret) });
    issue({ kind: 'approve', batchId: '7-1', by: 'grace', via: 'terminal' });
    const isOpen = (method: string, path: string) =>
      method === 'POST' && path === '/repos/alice/brewery/issues';
    await (await open(losing(api, isOpen, 3))).applyEffects();
    assert.equal(allSubIssues(log.state(), '7-1'), undefined);
    for (const driver of drivers.splice(0)) driver.close();
    await (await open()).applyEffects();
    assert.deepStrictEqual(allSubIssues(log.state(), '7-1'), [8, 9, 10]);
    const left = '[left out: a text of step plan that looks like a secret]';
    assert.equal(api.issue(brewery, 8)?.title, left);
    assert.ok(!JSON.stringify(api.issues).includes(token));
    const body = api.issue(brewery, 10)?.body ?? '';
    assert.ok(body.startsWith('Sub-order `cli` of #7, from the plan of batch `7-1`.'), body);
    for (const line of [
      '- Builds in acme/api: one endpoint, about 300 lines',
      '- Done when: cli answers 200',
      '- Recipe `tdd`: a test can pin it',
      '- Not ready: the flags are open',
    ]) {
      assert.ok(body.split('\n').includes(line), body);
    }
    assert.ok(!(api.issue(brewery, 9)?.body ?? '').includes('Not ready'));
  });

  it("says in a sub-issue that its batch skips its recipe's test-first steps, and why (ADR 0371)", async () => {
    const off: PlanReport = {
      subOrders: [
        subOrder('api', { testFirst: false, testFirstOff: 'it only rewords the help' }),
        subOrder('ui'),
      ],
    };
    issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
    issue({ kind: 'route', batchId: '7-1', recipe: 'pale', reason: 'label', source: 'label' });
    const ref = { batchId: '7-1', stepId: 'plan', attempt: 1 };
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    issue({ kind: 'finish', ...ref, ending: planned(off) });
    issue({ kind: 'approve', batchId: '7-1', by: 'grace', via: 'terminal' });
    await (await open()).applyEffects();
    const line =
      "- Test-first off, so its batch skips its recipe's test-first steps: it only rewords the help";
    const body = api.issue(brewery, 8)?.body ?? '';
    assert.ok(body.split('\n').includes(line), body);
    assert.ok(!(api.issue(brewery, 9)?.body ?? '').includes('Test-first'));
  });

  it("prints each check of a sub-order's doneWhen on its own line under Done when in its sub-issue (#2031)", async () => {
    const checks: PlanReport = {
      subOrders: [subOrder('api', { doneWhen: ['api answers 200', 'api logs the call'] })],
    };
    issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
    issue({ kind: 'route', batchId: '7-1', recipe: 'pale', reason: 'label', source: 'label' });
    const ref = { batchId: '7-1', stepId: 'plan', attempt: 1 };
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    issue({ kind: 'finish', ...ref, ending: planned(checks) });
    issue({ kind: 'approve', batchId: '7-1', by: 'grace', via: 'terminal' });
    await (await open()).applyEffects();
    const body = api.issue(brewery, 8)?.body ?? '';
    assert.ok(body.includes('\n- Done when:\n  - api answers 200\n  - api logs the call\n'), body);
  });

  it("names in each sub-issue of a Brewery order the ADR id its records take: the order's number in four digits and a letter in plan order (ADR 1455)", async () => {
    approved();
    await (await open()).applyEffects();
    assert.deepStrictEqual(failed(), []);
    for (const [number, id] of [
      [8, '0007a'],
      [9, '0007b'],
      [10, '0007c'],
    ] as const) {
      assert.ok(lines(number).includes(adrLine(id)), lines(number).join('\n'));
    }
  });

  it('names no ADR id in the sub-issue of a 27th sub-order, which has no letter left (ADR 1455)', async () => {
    const many: PlanReport = {
      subOrders: Array.from({ length: 27 }, (_, at) => subOrder(`s${at + 1}`)),
    };
    issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
    issue({ kind: 'route', batchId: '7-1', recipe: 'pale', reason: 'label', source: 'label' });
    const ref = { batchId: '7-1', stepId: 'plan', attempt: 1 };
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    issue({ kind: 'finish', ...ref, ending: planned(many) });
    issue({ kind: 'approve', batchId: '7-1', by: 'grace', via: 'terminal' });
    await (await open()).applyEffects();
    assert.deepStrictEqual(failed(), []);
    // Sub-orders s1 to s27 are Brewery issues 8 to 34.
    assert.ok(lines(33).includes(adrLine('0007z')), lines(33).join('\n'));
    assert.ok(!lines(34).some((line) => line.startsWith('- ADR id')), lines(34).join('\n'));
  });

  describe("a change under .claude/ is a person's entry (#1266)", () => {
    /** Order 7 planned as `plan` and the plan approved. */
    const approve = (plan: PlanReport): void => {
      issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
      issue({ kind: 'route', batchId: '7-1', recipe: 'pale', reason: 'label', source: 'label' });
      const ref = { batchId: '7-1', stepId: 'plan', attempt: 1 };
      issue({
        kind: 'record',
        event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
      });
      issue({ kind: 'finish', ...ref, ending: planned(plan) });
      issue({ kind: 'approve', batchId: '7-1', by: 'grace', via: 'terminal' });
    };
    const page = (more: Partial<PlannedSubOrder> = {}) =>
      subOrder('page', { touches: [{ path: '.claude/rules/demo.md' }], ...more });
    const withPage: PlanReport = { subOrders: [subOrder('api'), page()] };

    it('opens it unlabelled, with no intake label and no recipe, under the order', async () => {
      approve(withPage);
      await (await open()).applyEffects();
      assert.deepStrictEqual(failed(), []);
      assert.deepStrictEqual(opened(), [
        {
          number: 8,
          title: 'Build api',
          labels: ['foedrum:sub-order', 'recipe:tdd'],
          blockedBy: undefined,
        },
        { number: 9, title: 'Build page', labels: [], blockedBy: undefined },
      ]);
      assert.deepStrictEqual(api.issue(brewery, 7)?.subIssues, [8, 9]);
    });

    it('opens it once, also after a kill between two effects', async () => {
      approve(withPage);
      const isOpen = (method: string, path: string) =>
        method === 'POST' && path === '/repos/alice/brewery/issues';
      // The person's entry lands on GitHub, and the run is killed before its answer comes.
      await (await open(losing(api, isOpen, 2))).applyEffects();
      for (const driver of drivers.splice(0)) driver.close();
      await (await open()).applyEffects();
      assert.equal(posts('issues'), 2);
      assert.deepStrictEqual(
        opened()?.map(({ labels }) => labels),
        [['foedrum:sub-order', 'recipe:tdd'], []],
      );
    });

    it('never puts it in the ready set, though nothing blocks it, and starts the brewed sub-order', async () => {
      approve(withPage);
      await (await open()).applyEffects();
      assert.deepStrictEqual(
        readySubOrders(log.state()).map(({ issue: number }) => number),
        [8],
      );
    });

    it('never puts it in the ready set when it is the only entry of the plan', async () => {
      approve({ subOrders: [page()] });
      await (await open()).applyEffects();
      assert.deepStrictEqual(failed(), []);
      assert.deepStrictEqual(readySubOrders(log.state()), []);
    });

    describe("what a person's entry waits on (issue #1940)", () => {
      const body = (number: number): string => api.issue(brewery, number)?.body ?? '';
      const PUSH = /push to the branch of its pull request/i;
      // Typed as the kinds the plan has, so this file typechecks before and after `branch` is one.
      const branch = 'branch' as PlannedSubOrder['dependencies'][number]['kind'];

      it("a person's entry with a branch dependency gets a blocked-by link and a body that names the blocker's branch", async () => {
        approve({
          subOrders: [subOrder('api'), page({ dependencies: [{ on: 'api', kind: branch }] })],
        });
        await (await open()).applyEffects();
        assert.deepStrictEqual(failed(), []);
        assert.deepStrictEqual(api.issue(brewery, 9)?.blockedBy, [8]);
        assert.match(body(9), /#8\b/);
        assert.match(body(9), PUSH);
        assert.deepStrictEqual(log.state().orders.get(7)?.dependencies, [
          { subOrder: 9, blockedBy: 8, kind: 'branch' },
        ]);
      });

      it("a person's entry with a code dependency names the blocker's issue and no branch to push to", async () => {
        approve({
          subOrders: [subOrder('api'), page({ dependencies: [{ on: 'api', kind: 'code' }] })],
        });
        await (await open()).applyEffects();
        assert.deepStrictEqual(failed(), []);
        assert.deepStrictEqual(api.issue(brewery, 9)?.blockedBy, [8]);
        assert.match(body(9), /#8\b/);
        assert.doesNotMatch(body(9), PUSH);
      });

      it("opens the entry after the blocker it is listed before, so its body names the blocker's issue", async () => {
        approve({
          subOrders: [page({ dependencies: [{ on: 'api', kind: branch }] }), subOrder('api')],
        });
        await (await open()).applyEffects();
        assert.deepStrictEqual(failed(), []);
        // The blocker opens first as #8, so the entry is #9 and can name it.
        assert.deepStrictEqual(api.issue(brewery, 9)?.blockedBy, [8]);
        assert.match(body(9), /#8\b/);
        assert.match(body(9), PUSH);
        assert.match(body(8), /Sub-order `api` of #7/);
        assert.doesNotMatch(body(8), PUSH);
      });

      it('names each blocker of an entry that waits for two, one by code and one by branch', async () => {
        approve({
          subOrders: [
            subOrder('api'),
            subOrder('lib'),
            page({
              dependencies: [
                { on: 'api', kind: 'code' },
                { on: 'lib', kind: branch },
              ],
            }),
          ],
        });
        await (await open()).applyEffects();
        assert.deepStrictEqual(failed(), []);
        assert.deepStrictEqual(api.issue(brewery, 10)?.blockedBy, [8, 9]);
        assert.match(body(10), /#8\b/);
        assert.match(body(10), /#9\b/);
        assert.match(body(10), PUSH);
      });

      it("a person's entry that waits on nothing names no blocker and no branch: regression test", async () => {
        approve(withPage);
        await (await open()).applyEffects();
        assert.deepStrictEqual(failed(), []);
        assert.match(body(9), /Why a person: no brewer may change a file under `\.claude\/`/);
        assert.doesNotMatch(body(9), PUSH);
        assert.doesNotMatch(body(9), /#8\b/);
        assert.equal(api.issue(brewery, 9)?.blockedBy, undefined);
      });

      it("the blocker's own body does not tell it to push to a branch: regression test", async () => {
        approve({
          subOrders: [subOrder('api'), page({ dependencies: [{ on: 'api', kind: 'code' }] })],
        });
        await (await open()).applyEffects();
        assert.match(body(8), /Sub-order `api` of #7/);
        assert.doesNotMatch(body(8), PUSH);
      });
    });

    it('opens an entry that touches only a path that starts like .claude/ as a brewed sub-order: regression test', async () => {
      approve({ subOrders: [page({ touches: [{ path: '.claude-plugin/plugin.json' }] })] });
      await (await open()).applyEffects();
      assert.deepStrictEqual(
        opened()?.map(({ labels }) => labels),
        [['foedrum:sub-order', 'recipe:tdd']],
      );
      assert.deepStrictEqual(
        readySubOrders(log.state()).map(({ issue: number }) => number),
        [8],
      );
    });
  });

  it('links a sub-order blocked by two others to both, each once: regression test', async () => {
    const twice: PlanReport = {
      subOrders: [
        ...three.subOrders.slice(0, 2),
        subOrder('cli', {
          dependencies: [
            { on: 'api', kind: 'release' },
            { on: 'ui', kind: 'code' },
          ],
        }),
      ],
    };
    issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
    issue({ kind: 'route', batchId: '7-1', recipe: 'pale', reason: 'label', source: 'label' });
    const ref = { batchId: '7-1', stepId: 'plan', attempt: 1 };
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    issue({ kind: 'finish', ...ref, ending: planned(twice) });
    issue({ kind: 'approve', batchId: '7-1', by: 'grace', via: 'terminal' });
    const driver = await open();
    await driver.applyEffects();
    await driver.applyEffects();
    assert.deepStrictEqual(failed(), []);
    assert.deepStrictEqual(api.issue(brewery, 10)?.blockedBy, [8, 9]);
    assert.equal(posts('issues/10/dependencies/blocked_by'), 2);
    assert.deepStrictEqual(log.state().orders.get(7)?.dependencies, [
      { subOrder: 9, blockedBy: 8, kind: 'code' },
      { subOrder: 10, blockedBy: 8, kind: 'release' },
      { subOrder: 10, blockedBy: 9, kind: 'code' },
    ]);
  });

  it('opens nothing for a plan that waits for its review, nor for a batch on tap without a plan', async () => {
    issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
    issue({ kind: 'route', batchId: '7-1', recipe: 'pale', reason: 'label', source: 'label' });
    const ref = { batchId: '7-1', stepId: 'plan', attempt: 1 };
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    issue({ kind: 'finish', ...ref, ending: planned(three) });
    issue({ kind: 'order', batchId: '5-1', order: { issue: 5 } });
    issue({ kind: 'route', batchId: '5-1', recipe: 'half', reason: 'label', source: 'label' });
    const build = { batchId: '5-1', stepId: 'build', attempt: 1 };
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...build }),
    });
    issue({
      kind: 'finish',
      ...build,
      ending: { kind: 'succeeded', output: { status: 'done', summary: 'Built', assumptions: [] } },
    });
    assert.equal(log.state().batches.get('7-1')?.lane.kind, 'stuck');
    assert.equal(log.state().batches.get('5-1')?.lane.kind, 'on_tap');
    const driver = await open();
    await driver.applyEffects();
    assert.deepStrictEqual(api.requests, []);
    assert.deepStrictEqual(openedSubIssues(log.state(), '7-1'), []);
  });

  it('admits the breakdown from the approved batch on tap only for the approved attempt: regression test', () => {
    approved();
    const breakdown = (plan?: { stepId: string; attempt: number }) =>
      log.issue(
        {
          kind: 'record',
          event: eventBuilders['order.decomposed']({
            batchId: '7-1',
            subOrders: [{ issue: 8, repo: 'acme/api', entry: 'api' }],
            dependencies: [],
            ...(plan === undefined ? {} : { plan }),
          }),
        },
        at,
      ).kind;
    assert.equal(breakdown(), 'refused');
    assert.equal(breakdown({ stepId: 'plan', attempt: 2 }), 'refused');
    assert.equal(breakdown({ stepId: 'replan', attempt: 1 }), 'refused');
    assert.equal(breakdown({ stepId: 'plan', attempt: 1 }), 'accepted');
    assert.deepStrictEqual(log.state().orders.get(7)?.subOrders, [8]);
  });

  /** Status and plan comments kept in memory, and their bodies. */
  const commentsInMemory = () => {
    const bodies = new Map<number, { issue: number; body: string }>();
    let ids = 0;
    const comments: StatusComments = {
      find: async (_repo, issue, marker) => {
        const found = [...bodies].find(([, c]) => c.issue === issue && c.body.endsWith(marker));
        return found === undefined ? undefined : { id: found[0], body: found[1].body };
      },
      read: async (_repo, id) => bodies.get(id)?.body,
      create: async (_repo, issue, body) => {
        bodies.set(++ids, { issue, body });
        return ids;
      },
      edit: async (_repo, id, body) => {
        const found = bodies.get(id);
        if (found === undefined) return 'gone';
        found.body = body;
        return 'edited';
      },
    };
    return {
      comments,
      texts: () => [...bodies.values()].map(({ body }) => body),
      issues: () => [...bodies.values()].map(({ issue }) => issue),
    };
  };

  /**
   * The claimed issue `acme/web#target` planned as `three` and the plan approved, its Brewery issue
   * `order` recorded by the batch's effect: batch `batchId` is on tap.
   */
  const claimedApproved = (batchId: string, target: number, order: number): void => {
    issue({ kind: 'order', batchId, order: { issue: target, repo: 'acme/web' } });
    issue({ kind: 'route', batchId, recipe: 'pale', reason: 'label', source: 'label' });
    issue({
      kind: 'record',
      event: eventBuilders['effect.applied']({
        key: effectKey.encode({ batchId, effect: 'order.issue' }),
        result: order,
      }),
    });
    const ref = { batchId, stepId: 'plan', attempt: 1 };
    issue({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    issue({ kind: 'finish', ...ref, ending: planned(three) });
    issue({ kind: 'approve', batchId, by: 'grace', via: 'terminal' });
    assert.equal(log.state().batches.get(batchId)?.lane.kind, 'on_tap');
  };

  describe("a claimed order's approved plan (ADR 0144, ADR 0285)", () => {
    // Target issue acme/web#3 is the order of Brewery issue 7; the Brewery's own issues are 7 and up.
    const claimed = () => claimedApproved('web-3', 3, 7);

    it("opens the sub-issues of an approved plan under the claimed order's Brewery issue, once, with the labels and links of a Brewery order's", async () => {
      claimed();
      const driver = await open();
      await driver.applyEffects();
      await driver.applyEffects();
      assert.deepStrictEqual(failed(), []);
      assert.deepStrictEqual(opened(), created);
      assert.deepStrictEqual(api.issue(brewery, 7)?.subIssues, [8, 9, 10]);
      assert.equal(posts('issues'), 3);
      assert.equal(posts('issues/7/sub_issues'), 3);
      assert.equal(posts('issues/3/sub_issues'), 0);
      assert.deepStrictEqual(openedSubIssues(log.state(), 'web-3'), [
        { id: 'api', number: 8 },
        { id: 'ui', number: 9 },
        { id: 'cli', number: 10 },
      ]);
    });

    it('opens nothing in the target repository, and asks it nothing', async () => {
      claimed();
      const driver = await open();
      await driver.applyEffects();
      assert.deepStrictEqual(opened(), created);
      assert.equal(api.issues['acme/web'], undefined);
      assert.ok(
        api.requests.every((request) => request.includes('/repos/alice/brewery/')),
        api.requests.join('\n'),
      );
    });

    it("records the breakdown under the order's Brewery issue, never its target issue's number", async () => {
      claimed();
      await (await open()).applyEffects();
      const state = log.state();
      assert.deepStrictEqual(state.orders.get(7)?.subOrders, [8, 9, 10]);
      assert.deepStrictEqual(state.orders.get(7)?.dependencies, [
        { subOrder: 9, blockedBy: 8, kind: 'code' },
        { subOrder: 10, blockedBy: 8, kind: 'release' },
      ]);
      assert.deepStrictEqual(
        [8, 9, 10].map((number) => state.subOrders.get(number)?.order),
        [7, 7, 7],
      );
      assert.equal(state.orders.get(3), undefined);
      assert.equal(state.batches.get('web-3')?.decomposed, true);
    });

    it("lets the ready set start the sub-orders no release holds at the claimed order, under its batch, the code blocker left to the Brewery issue's links", async () => {
      claimed();
      await (await open()).applyEffects();
      assert.deepStrictEqual(readySubOrders(log.state()), [
        {
          order: 7,
          issue: 8,
          parentBatchId: 'web-3',
          plan: { batchId: 'web-3', stepId: 'plan', attempt: 1, entry: 'api' },
        },
        {
          order: 7,
          issue: 9,
          parentBatchId: 'web-3',
          plan: { batchId: 'web-3', stepId: 'plan', attempt: 1, entry: 'ui' },
        },
      ]);
    });

    it('opens nothing twice after a kill between two effects, and the next run finishes the rest', async () => {
      claimed();
      const isOpen = (method: string, path: string) =>
        method === 'POST' && path === '/repos/alice/brewery/issues';
      // The second issue lands on GitHub, and the run is killed before its answer comes.
      await (await open(losing(api, isOpen, 2))).applyEffects();
      assert.equal(failed().length, 1);
      assert.equal(api.issues[brewery]?.length, 3);
      assert.deepStrictEqual(log.state().orders.get(7)?.subOrders ?? [], []);
      for (const driver of drivers.splice(0)) driver.close();
      await (await open()).applyEffects();
      assert.equal(failed().length, 1);
      assert.deepStrictEqual(opened(), created);
      assert.deepStrictEqual(api.issue(brewery, 7)?.subIssues, [8, 9, 10]);
      assert.equal(posts('issues'), 3);
      assert.deepStrictEqual(log.state().orders.get(7)?.subOrders, [8, 9, 10]);
      const breakdowns = store
        .eventsAfter(0)
        .filter(({ event }) => event.type === 'order.decomposed').length;
      assert.equal(breakdowns, 1);
    });

    it('applies a plan that was approved and waiting on tap before this run, at its first tick, with no command', async () => {
      claimed();
      // Nothing of the plan is applied yet, as for a Brewery whose plan waited for this change.
      assert.deepStrictEqual(openedSubIssues(log.state(), 'web-3'), []);
      assert.equal(log.state().batches.get('web-3')?.decomposed, undefined);
      const { comments, texts } = commentsInMemory();
      await (await open(api.fetch, comments)).tick();
      assert.deepStrictEqual(opened(), created);
      assert.equal(log.state().batches.get('web-3')?.decomposed, true);
      assert.ok(
        texts().some((body) => body.includes('Sub-issues: `api` #8, `ui` #9, `cli` #10.')),
        texts().join('\n---\n'),
      );
    });

    it("writes the plan and status comments on the order's Brewery issue only: regression test", async () => {
      claimed();
      const { comments, issues } = commentsInMemory();
      await (await open(api.fetch, comments)).applyEffects();
      assert.deepStrictEqual(failed(), []);
      assert.ok(issues().length > 0, 'comments are written');
      assert.ok(
        issues().every((number) => number === 7),
        issues().join(', '),
      );
    });

    it("names in each sub-issue the ADR id its records take: the claimed issue's number and a letter in plan order (ADR 1455)", async () => {
      claimedApproved('web-1385', 1385, 7);
      await (await open()).applyEffects();
      assert.deepStrictEqual(failed(), []);
      for (const [number, id] of [
        [8, '1385a'],
        [9, '1385b'],
        [10, '1385c'],
      ] as const) {
        assert.ok(lines(number).includes(adrLine(id)), lines(number).join('\n'));
      }
    });

    it('keeps the sub-orders of a Brewery order and of a claimed issue of the same number apart', async () => {
      // A second Brewery issue is the order of acme/web#7, whose number is the Brewery order 7's.
      api.issues[brewery]?.push({
        number: 12,
        labels: ['recipe:pale'],
        author: login,
        title: 'Claimed',
      });
      approved();
      claimedApproved('web-7', 7, 12);
      const driver = await open();
      await driver.applyEffects();
      await driver.applyEffects();
      assert.deepStrictEqual(failed(), []);
      const under = (order: number) => api.issue(brewery, order)?.subIssues ?? [];
      assert.equal(under(7).length, 3);
      assert.equal(under(12).length, 3);
      assert.deepStrictEqual(
        under(7).filter((number) => under(12).includes(number)),
        [],
      );
      const state = log.state();
      assert.deepStrictEqual(state.orders.get(7)?.subOrders, under(7));
      assert.deepStrictEqual(state.orders.get(12)?.subOrders, under(12));
      assert.deepStrictEqual(state.orders.get(7)?.batchIds, ['7-1']);
      for (const number of under(7)) assert.equal(state.subOrders.get(number)?.order, 7);
      for (const number of under(12)) assert.equal(state.subOrders.get(number)?.order, 12);
    });

    it("applies the plan of a claimed issue whose target number is a sub-order's of another Brewery order", async () => {
      // Order 7 is applied first: its sub-orders are the Brewery issues 8, 9 and 10.
      approved();
      const driver = await open();
      await driver.applyEffects();
      assert.deepStrictEqual(log.state().orders.get(7)?.subOrders, [8, 9, 10]);
      api.issues[brewery]?.push({
        number: 12,
        labels: ['recipe:pale'],
        author: login,
        title: 'Claimed',
      });
      // acme/web#8 shares its number with sub-order 8, and is the order of Brewery issue 12.
      claimedApproved('web-8', 8, 12);
      await driver.applyEffects();
      assert.deepStrictEqual(failed(), []);
      const state = log.state();
      assert.equal(state.batches.get('web-8')?.decomposed, true);
      assert.deepStrictEqual(state.orders.get(12)?.subOrders, api.issue(brewery, 12)?.subIssues);
      assert.equal(api.issue(brewery, 12)?.subIssues?.length, 3);
      // Sub-order 8 stays order 7's, with its own breakdown.
      assert.equal(state.subOrders.get(8)?.order, 7);
      assert.deepStrictEqual(state.orders.get(7)?.subOrders, [8, 9, 10]);
    });
  });

  describe('when its source cannot be read (ADR 0335)', () => {
    const planOf = (texts: readonly string[]) =>
      texts.find((body) => body.startsWith(PLAN_HEADING)) ?? '';
    const statusOf = (texts: readonly string[]) =>
      texts.find((body) => !body.startsWith(PLAN_HEADING)) ?? '';
    const decomposed = () =>
      store.eventsAfter(0).filter(({ event }) => event.type === 'order.decomposed');

    it('writes the comments without the sub-issues, opens none and records no breakdown', async () => {
      approved();
      const { comments, texts } = commentsInMemory();
      const driver = await open(api.fetch, comments, () => true);
      await driver.tick();
      assert.ok(planOf(texts()).startsWith(PLAN_HEADING), 'the plan comment is written');
      assert.match(statusOf(texts()), /Running\*\*: the sub-orders brew/);
      assert.doesNotMatch(planOf(texts()), /Sub-issues:/);
      assert.deepStrictEqual(opened(), []);
      assert.deepStrictEqual(decomposed(), []);
      assert.deepStrictEqual(driver.held(), ['7-1']);
      assert.equal(notices.filter(({ kind }) => kind === 'batch_effects_failed').length, 1);
    });

    it('opens them once it reads, and both comments come to name them', async () => {
      approved();
      const { comments, texts } = commentsInMemory();
      let unreadable = true;
      const driver = await open(api.fetch, comments, () => unreadable);
      await driver.tick();
      assert.doesNotMatch(statusOf(texts()), /sub-issues/);
      assert.match(statusOf(texts()), /Running\*\*: the sub-orders brew/);
      unreadable = false;
      await driver.tick();
      assert.deepStrictEqual(opened(), created);
      assert.equal(decomposed().length, 1);
      assert.ok(
        planOf(texts()).includes('Sub-issues: `api` #8, `ui` #9, `cli` #10.'),
        planOf(texts()),
      );
      assert.ok(statusOf(texts()).includes('- #8 in acme/api: not ordered yet'), statusOf(texts()));
    });
  });

  it('names the sub-issues in the plan comment and on the On tap line of the status comment: regression test', async () => {
    approved();
    const bodies = new Map<number, { issue: number; body: string }>();
    let ids = 0;
    const comments: StatusComments = {
      find: async (_repo, issue, marker) => {
        const found = [...bodies].find(([, c]) => c.issue === issue && c.body.endsWith(marker));
        return found === undefined ? undefined : { id: found[0], body: found[1].body };
      },
      read: async (_repo, id) => bodies.get(id)?.body,
      create: async (_repo, issue, body) => {
        bodies.set(++ids, { issue, body });
        return ids;
      },
      edit: async (_repo, id, body) => {
        const found = bodies.get(id);
        if (found === undefined) return 'gone';
        found.body = body;
        return 'edited';
      },
    };
    const driver = await open(api.fetch, comments);
    await driver.applyEffects();
    assert.deepStrictEqual(failed(), []);
    const texts = [...bodies.values()].map(({ body }) => body);
    const plan = texts.find((body) => body.startsWith(PLAN_HEADING)) ?? '';
    assert.ok(plan.includes('\n\nSub-issues: `api` #8, `ui` #9, `cli` #10.\n'), plan);
    const status = texts.find((body) => !body.startsWith(PLAN_HEADING)) ?? '';
    const onTap =
      '🍺 **Running**: the sub-orders brew (#8, #9, #10); plan approved by a person (terminal)';
    assert.ok(status.split('\n').includes(onTap), status);
  });

  // The plan the engineer and the walk-through of a stocktake end with: its orders, and a decision
  // for each finding. Each order is filed as an issue a person refines first.
  describe('the approved plan of a walk-through of a stocktake (ADR 1881b)', () => {
    const decided = (finding: number, action: string, order?: string) => ({
      finding,
      action,
      ...(order === undefined ? {} : { order }),
      why: `the engineer's reason for finding ${finding}`,
    });
    const walked = (plan: PlanReport, decisions: readonly unknown[]): Ending => ({
      kind: 'succeeded',
      output: JSON.parse(
        JSON.stringify({
          status: 'done',
          summary: 'Walked through',
          assumptions: [],
          ...plan,
          decisions,
        }),
      ),
    });
    /** Order 7 walked through into `plan` with `decisions`, and the plan approved. */
    const approvedWalk = (plan: PlanReport, decisions: readonly unknown[]): void => {
      issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
      issue({
        kind: 'route',
        batchId: '7-1',
        recipe: 'stocktake',
        reason: 'label',
        source: 'label',
      });
      const ref = { batchId: '7-1', stepId: 'walk-through', attempt: 1 };
      issue({
        kind: 'record',
        event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
      });
      issue({ kind: 'finish', ...ref, ending: walked(plan, decisions) });
      issue({ kind: 'approve', batchId: '7-1', by: 'grace', via: 'terminal' });
      assert.equal(log.state().batches.get('7-1')?.lane.kind, 'on_tap');
    };
    const HELD = ['foedrum:sub-order', 'needs-refinement'];
    const orders: PlanReport = {
      subOrders: [
        subOrder('api'),
        subOrder('ui', { repo: 'acme/web', dependencies: [{ on: 'api', kind: 'code' }] }),
        subOrder('cli', { ready: false, refinement: 'the flags are open' }),
      ],
    };
    const FIVE = [
      decided(1, 'fix', 'api'),
      decided(2, 'fold', 'api'),
      decided(3, 'fix', 'ui'),
      decided(4, 'fix', 'cli'),
      decided(5, 'leave'),
      decided(6, 'question'),
    ];

    it('opens one issue for each order, held by needs-refinement with no recipe label, and none for a finding, a fold, a leave or a question', async () => {
      approvedWalk(orders, FIVE);
      await (await open()).applyEffects();
      assert.deepStrictEqual(failed(), []);
      assert.deepStrictEqual(opened(), [
        { number: 8, title: 'Build api', labels: HELD, blockedBy: undefined },
        { number: 9, title: 'Build ui', labels: HELD, blockedBy: [8] },
        { number: 10, title: 'Build cli', labels: HELD, blockedBy: undefined },
      ]);
      assert.equal(posts('issues'), 3);
      assert.deepStrictEqual(api.issue(brewery, 7)?.subIssues, [8, 9, 10]);
      assert.deepStrictEqual(
        api.issues[brewery]?.flatMap(({ labels }) =>
          labels.filter((label) => label.startsWith('recipe:')),
        ),
        ['recipe:pale'],
        'only the order itself has a recipe label',
      );
    });

    it('holds an order the plan marked ready too, and never an order twice over: needs-refinement is one label', async () => {
      approvedWalk(orders, FIVE);
      await (await open()).applyEffects();
      for (const number of [8, 9, 10]) {
        const labels = api.issue(brewery, number)?.labels ?? [];
        assert.equal(
          labels.filter((label) => label === 'needs-refinement').length,
          1,
          `#${number}`,
        );
      }
    });

    it('records the breakdown, so the order ends with its issues, and files them once when applied twice', async () => {
      approvedWalk(orders, FIVE);
      const driver = await open();
      await driver.applyEffects();
      await driver.applyEffects();
      assert.deepStrictEqual(failed(), []);
      assert.equal(posts('issues'), 3);
      assert.deepStrictEqual(log.state().orders.get(7)?.subOrders, [8, 9, 10]);
      assert.deepStrictEqual(allSubIssues(log.state(), '7-1'), [8, 9, 10]);
    });

    it('opens nothing for a stocktake plan that waits for its review', async () => {
      issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
      issue({
        kind: 'route',
        batchId: '7-1',
        recipe: 'stocktake',
        reason: 'label',
        source: 'label',
      });
      const ref = { batchId: '7-1', stepId: 'walk-through', attempt: 1 };
      issue({
        kind: 'record',
        event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
      });
      issue({ kind: 'finish', ...ref, ending: walked(orders, FIVE) });
      assert.equal(log.state().batches.get('7-1')?.lane.kind, 'stuck');
      await (await open()).applyEffects();
      assert.deepStrictEqual(api.requests, []);
    });

    it('leaves what looks like a secret out of an issue, the engineer’s reasons included, and still files the other orders', async () => {
      // Built at run time, so no scanner takes this file for one that holds a token.
      const token = ['ghp', 'A1b2'.repeat(9)].join('_');
      const leaky: PlanReport = {
        subOrders: [
          subOrder('api', { title: token, doneWhen: [`answers 200 with ${token}`] }),
          subOrder('ui', { repo: 'acme/web' }),
        ],
      };
      approvedWalk(leaky, [
        { ...decided(1, 'fix', 'api'), why: `the header carries ${token}` },
        decided(2, 'fix', 'ui'),
      ]);
      await (await open()).applyEffects();
      assert.deepStrictEqual(failed(), []);
      assert.equal(
        api.issue(brewery, 8)?.title,
        '[left out: a text of step walk-through that looks like a secret]',
      );
      assert.equal(api.issue(brewery, 9)?.title, 'Build ui');
      assert.ok(!JSON.stringify(api.issues).includes(token), 'a key reached GitHub');
    });
  });

  describe('a plan approved with --blocked-by (#2370)', () => {
    const BLOCKER = { repo: 'acme/api', number: 12 };
    /** Two sub-orders that wait for nothing of each other. */
    const apart: PlanReport = {
      subOrders: [subOrder('api'), subOrder('ui', { repo: 'acme/web' })],
    };
    /** `ui` waits for `api`'s code. */
    const chained: PlanReport = {
      subOrders: [subOrder('api'), subOrder('ui', { dependencies: [{ on: 'api', kind: 'code' }] })],
    };

    beforeEach(() => {
      api.issues['acme/api'] = [blockerIssue(3), blockerIssue(8), blockerIssue(12)];
    });

    /** Order 7 planned as `plan` and approved with `--blocked-by` each of `blockers`. */
    const approvedBlocked = async (plan: PlanReport, ...blockers: string[]): Promise<void> => {
      issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
      issue({ kind: 'route', batchId: '7-1', recipe: 'pale', reason: 'label', source: 'label' });
      const ref = { batchId: '7-1', stepId: 'plan', attempt: 1 };
      issue({
        kind: 'record',
        event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
      });
      issue({ kind: 'finish', ...ref, ending: planned(plan) });
      const result = await runCli(
        ['approve', '7', ...blockers.flatMap((each) => ['--blocked-by', each])],
        storeCliContext(store, recipes, { ...githubReadsOf(api), now: () => at }),
      );
      assert.equal(result.exitCode, 0, result.stderr);
    };

    const elsewhere = (number: number) => api.issue(brewery, number)?.blockedByElsewhere;
    const here = (number: number) => api.issue(brewery, number)?.blockedBy ?? [];
    const linkPosts = (number: number) => posts(`issues/${number}/dependencies/blocked_by`);
    const isLink = (method: string, path: string) =>
      method === 'POST' && path.endsWith('/dependencies/blocked_by');
    const decomposed = () => log.state().orders.get(7)?.subOrders;
    const ready = () => readySubOrders(log.state()).map(({ issue: number }) => number);

    /** An intake pass of the Brewery, and the lines it holds issues with. */
    const intakePass = async (): Promise<string[]> => {
      const client = createGitHubClient({ exec: ghOver(api.fetch).exec });
      const held: string[] = [];
      await createIntake({
        log,
        brewery,
        tracker: githubTargetTracker(createGitHubReads(client)),
        claims: fakeGitHub().host,
        claimant: { brewery, login },
        authors: [login],
        repositories: [],
        capacity: 5,
        clock: () => at,
        report: (notice) => {
          if (notice.kind === 'held') held.push(`#${notice.issue}: ${notice.reason}`);
        },
      }).poll();
      return held;
    };
    const batches = () => [...log.state().batches.keys()];

    it('approve --blocked-by links every issue it opens to the issue before the order is decomposed', async () => {
      await approvedBlocked(apart, 'api#12');
      // The sub-orders the breakdown listed as each link was added.
      const listed: unknown[] = [];
      const watched = (async (input: string | URL | Request, init: RequestInit = {}) => {
        if (isLink(init.method ?? 'GET', new URL(String(input)).pathname)) {
          listed.push(decomposed());
        }
        return api.fetch(input, init);
      }) as typeof globalThis.fetch;
      await (await open(watched)).applyEffects();
      assert.deepStrictEqual(failed(), []);
      assert.deepStrictEqual([elsewhere(8), elsewhere(9)], [[BLOCKER], [BLOCKER]]);
      assert.deepStrictEqual(listed, [[], []]);
      assert.deepStrictEqual(decomposed(), [8, 9]);
    });

    it('a sub-order that waits for another one is linked to the issue as well', async () => {
      await approvedBlocked(three, 'api#12');
      await (await open()).applyEffects();
      assert.deepStrictEqual(failed(), []);
      for (const number of [9, 10]) {
        assert.deepStrictEqual(here(number), [8], `#${number}`);
        assert.deepStrictEqual(elsewhere(number), [BLOCKER], `#${number}`);
      }
      // The issue is no sub-order, so the breakdown lists the plan's dependencies alone.
      assert.deepStrictEqual(log.state().orders.get(7)?.dependencies, [
        { subOrder: 9, blockedBy: 8, kind: 'code' },
        { subOrder: 10, blockedBy: 8, kind: 'release' },
      ]);
    });

    it('a sub-order whose earlier part was closed by hand still waits for the issue', async () => {
      await approvedBlocked(chained, 'api#12');
      await (await open()).applyEffects();
      const first = api.issue(brewery, 8);
      assert.ok(first !== undefined, 'no sub-issue was opened');
      first.state = 'closed';
      const held = await intakePass();
      assert.ok(
        held.some((line) => line.startsWith('#9: ') && line.includes('acme/api#12')),
        held.join('\n'),
      );
      assert.deepStrictEqual(batches(), ['7-1']);
    });

    it('starts no sub-order over several passes of the intake, and the first by itself once the issue is closed', async () => {
      await approvedBlocked(chained, 'api#12');
      await (await open()).applyEffects();
      for (let pass = 0; pass < 3; pass++) await intakePass();
      assert.deepStrictEqual(decomposed(), [8, 9]);
      assert.deepStrictEqual(batches(), ['7-1']);
      const blocker = api.issue('acme/api', 12);
      assert.ok(blocker !== undefined);
      blocker.state = 'closed';
      await intakePass();
      assert.deepStrictEqual(batches(), ['7-1', '8-1']);
    });

    it('an entry for a person is linked to the issue', async () => {
      const page = subOrder('page', {
        touches: [{ path: '.claude/rules/demo.md' }],
        dependencies: [{ on: 'api', kind: 'code' }],
      });
      await approvedBlocked({ subOrders: [subOrder('api'), page] }, 'api#12');
      await (await open()).applyEffects();
      assert.deepStrictEqual(failed(), []);
      assert.deepStrictEqual(api.issue(brewery, 9)?.labels, []);
      assert.deepStrictEqual(here(9), [8]);
      assert.deepStrictEqual(elsewhere(9), [BLOCKER]);
      assert.deepStrictEqual(decomposed(), [8, 9]);
    });

    it('no sub-order of the plan is ready before its link is in the ledger', async () => {
      await approvedBlocked(apart, 'api#12');
      // The second of the two links to the issue fails and does not land.
      const serverError = () => new Response('{"message":"Server Error"}', { status: 500 });
      await (await open(losing(api, isLink, 2, serverError, false))).applyEffects();
      assert.equal(failed().length, 1);
      assert.deepStrictEqual(openedSubIssues(log.state(), '7-1'), [
        { id: 'api', number: 8 },
        { id: 'ui', number: 9 },
      ]);
      assert.deepStrictEqual(decomposed(), []);
      assert.deepStrictEqual(ready(), []);
      for (const driver of drivers.splice(0)) driver.close();
      await (await open()).applyEffects();
      assert.deepStrictEqual(ready(), [8, 9]);
      assert.deepStrictEqual([elsewhere(8), elsewhere(9)], [[BLOCKER], [BLOCKER]]);
    });

    it('a run killed between two links adds each link once', async () => {
      await approvedBlocked(chained, 'api#12');
      // The first link to the issue lands, and from its answer on nothing reaches GitHub: the run
      // is dead. The next run finds that link on GitHub alone, with no record in the ledger.
      const { id } = blockerIssue(12);
      let dead = false;
      const killed = (async (input: string | URL | Request, init: RequestInit = {}) => {
        if (dead) throw new Error('killed');
        const response = await api.fetch(input, init);
        if (
          isLink(init.method ?? 'GET', new URL(String(input)).pathname) &&
          (JSON.parse(String(init.body)) as { issue_id: number }).issue_id === id
        ) {
          dead = true;
          throw new Error('killed');
        }
        return response;
      }) as typeof globalThis.fetch;
      await (await open(killed)).applyEffects();
      assert.ok(dead, 'the run added no link to the issue');
      assert.deepStrictEqual(decomposed(), []);
      const failedWhenKilled = failed().length;
      for (const driver of drivers.splice(0)) driver.close();
      await (await open()).applyEffects();
      assert.equal(failed().length, failedWhenKilled);
      // #8 waits for the issue; #9 for #8 and for the issue: three links, each sent once.
      assert.equal(linkPosts(8) + linkPosts(9), 3);
      assert.deepStrictEqual(here(9), [8]);
      assert.deepStrictEqual([elsewhere(8), elsewhere(9)], [[BLOCKER], [BLOCKER]]);
      assert.deepStrictEqual(decomposed(), [8, 9]);
    });

    it('an issue of another repository with the number of a Brewery issue is not taken for it', async () => {
      // acme/api#8 has the number of `api`'s own sub-issue, which `ui` waits for too.
      await approvedBlocked(chained, 'api#8');
      await (await open()).applyEffects();
      assert.deepStrictEqual(failed(), []);
      assert.deepStrictEqual(here(9), [8]);
      assert.deepStrictEqual(elsewhere(9), [{ repo: 'acme/api', number: 8 }]);
      assert.deepStrictEqual(elsewhere(8), [{ repo: 'acme/api', number: 8 }]);
      assert.deepStrictEqual(decomposed(), [8, 9]);
    });

    it('links a Brewery issue and an issue of another repository that share a number, each', async () => {
      api.issues[brewery]?.push({ number: 3, labels: [], author: login, title: 'Milestone' });
      await approvedBlocked({ subOrders: [subOrder('api')] }, '#3', 'api#3');
      await (await open()).applyEffects();
      assert.deepStrictEqual(failed(), []);
      assert.deepStrictEqual(here(8), [3]);
      assert.deepStrictEqual(elsewhere(8), [{ repo: 'acme/api', number: 3 }]);
      assert.deepStrictEqual(decomposed(), [8]);
    });

    it('links an issue given twice once', async () => {
      await approvedBlocked({ subOrders: [subOrder('api')] }, 'api#12', 'api#12');
      await (await open()).applyEffects();
      assert.deepStrictEqual(failed(), []);
      assert.equal(linkPosts(8), 1);
      assert.deepStrictEqual(elsewhere(8), [BLOCKER]);
      assert.deepStrictEqual(decomposed(), [8]);
    });

    it('puts no link back that a person took off, and that sub-order starts', async () => {
      await approvedBlocked(apart, 'api#12');
      await (await open()).applyEffects();
      const first = api.issue(brewery, 8);
      assert.ok(first !== undefined, 'no sub-issue was opened');
      assert.deepStrictEqual(first.blockedByElsewhere, [BLOCKER]);
      first.blockedByElsewhere = [];
      for (const driver of drivers.splice(0)) driver.close();
      await (await open()).applyEffects();
      assert.deepStrictEqual(failed(), []);
      assert.deepStrictEqual([elsewhere(8), elsewhere(9)], [[], [BLOCKER]]);
      assert.equal(linkPosts(8), 1);
      await intakePass();
      assert.deepStrictEqual(batches(), ['7-1', '8-1']);
    });

    /** The comments on order 7 after a run that writes them: its status and its plan comment. */
    const commented = async (): Promise<{ status: string; plan: string }> => {
      const { comments, texts, issues } = commentsInMemory();
      await (await open(api.fetch, comments)).applyEffects();
      assert.deepStrictEqual(failed(), []);
      const onOrder = texts().filter((_, at) => issues()[at] === 7);
      return {
        status: onOrder.find((body) => !body.startsWith(PLAN_HEADING)) ?? '',
        plan: onOrder.find((body) => body.startsWith(PLAN_HEADING)) ?? '',
      };
    };
    const WAITS = /waits for `?api#12\b/;

    it("says in the order's status comment what the approved plan waits for", async () => {
      await approvedBlocked(apart, 'api#12');
      const { status } = await commented();
      assert.match(status, /approved.*waits for `?api#12\b/);
    });

    it('says in the plan comment what the approved plan waits for', async () => {
      await approvedBlocked(apart, 'api#12');
      const { plan } = await commented();
      assert.match(plan, WAITS);
    });

    it('says in neither comment that the plan waits once the issue is closed', async () => {
      await approvedBlocked(apart, 'api#12');
      const blocker = api.issue('acme/api', 12);
      assert.ok(blocker !== undefined);
      blocker.state = 'closed';
      const { status, plan } = await commented();
      assert.match(status, /plan approved/);
      assert.match(plan, /Approved by/);
      for (const text of [status, plan]) assert.doesNotMatch(text, /waits for/);
    });

    it('says nowhere that the plan waits once a sub-order has started', async () => {
      await approvedBlocked(apart, 'api#12');
      await (await open()).applyEffects();
      for (const driver of drivers.splice(0)) driver.close();
      // A person took the link off #8, and its batch started.
      const first = api.issue(brewery, 8);
      assert.ok(first !== undefined, 'no sub-issue was opened');
      first.blockedByElsewhere = [];
      issue({
        kind: 'order',
        batchId: '8-1',
        order: { issue: 8 },
        parentBatchId: '7-1',
        plan: { batchId: '7-1', stepId: 'plan', attempt: 1, entry: 'api' },
      });
      issue({ kind: 'route', batchId: '8-1', recipe: 'pale', reason: 'label', source: 'label' });
      const ref = { batchId: '8-1', stepId: 'plan', attempt: 1 };
      issue({
        kind: 'record',
        event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
      });
      const { status, plan } = await commented();
      const typed = await runCli(
        ['status', '#7'],
        storeCliContext(store, recipes, { ...githubReadsOf(api), now: () => at }),
      );
      assert.match(status, /plan approved/);
      assert.match(plan, /Approved by/);
      assert.match(typed.stdout, /#8\b/);
      for (const text of [status, plan, typed.stdout]) assert.doesNotMatch(text, /waits for/);
    });
  });
});
