// What `foedrum approve --blocked-by` refuses, what it links once the awaited issue closed or went,
// and when the plan stops being said to wait, through runCli, the driver's plan effects and intake
// passes over the fake GitHub API. No process starts and nothing reaches the network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CliContext, type CliResult, runCli } from '../../src/cli/run.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, type DriverNotice, openDriver } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { type EvaluateDeps, evaluateText } from '../../src/engine/evaluate-text.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createIntake } from '../../src/engine/intake.ts';
import { batchRows } from '../../src/engine/order-end.ts';
import { planIssueEffects } from '../../src/engine/plan-issues.ts';
import { planWaits } from '../../src/engine/plan-waits.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { SubIssues } from '../../src/engine/sub-issues.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { githubSubIssues } from '../../src/github/sub-issues.ts';
import { githubTargetTracker } from '../../src/github/tracker.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { append } from '../helpers/barkeeper.ts';
import { BREWERY, issuesConfig, LOGIN, WEB } from '../helpers/barkeeper-issues.ts';
import { gateStop } from '../helpers/barkeeper-stops.ts';
import { blockerIssue, githubReadsOf } from '../helpers/blocked-approval.ts';
import { breweryConfig, repositoryConfig } from '../helpers/brewery-config.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeIssues } from '../helpers/fake-evaluation-issues.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { type FakeGitHubApi, fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { subOrder } from '../helpers/mash-plan.ts';

const at = new Date('2026-10-31T09:00:00.000Z');
const recipes = fakeRecipes({
  // One plan step and no pull request: its plan waits for review.
  mash: fakeRecipe({ steps: ['plan'], pullRequests: [] }),
  gated: fakeRecipe({ steps: ['plan', 'gate', 'brew'], actions: { gate: 'gate' } }),
});
const entry = (id: string, more: { ready?: false; refinement?: string } = {}) => ({
  ...subOrder(id),
  dependencies: [],
  ...more,
});

/** How GitHub answers for an issue a person deleted. */
const DELETED = { status: 410, body: { message: 'This issue was deleted' } };
const SERVER_ERROR = { status: 500, body: { message: 'Server Error' } };

describe('a plan approved with --blocked-by, and what it waits for (#2370)', () => {
  let store: EventStore;
  let log: CommandLog;
  let api: FakeGitHubApi;
  /** The requests the fake answers otherwise, by method and path. */
  let answers: Map<string, { status: number; body: unknown }>;
  let notices: DriverNotice[];
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    answers = new Map();
    api = fakeGitHubApi({
      login: LOGIN,
      issues: {
        [BREWERY]: [
          { number: 3, labels: [], author: LOGIN, title: 'Milestone' },
          { number: 7, labels: [], author: LOGIN, title: 'Order' },
        ],
        'acme/api': [blockerIssue(3), blockerIssue(12)],
      },
      instead: (method, url) => answers.get(`${method} ${url.pathname}`),
    });
    notices = [];
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const issue = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, at);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** Plans batch `batchId`, ordered already, as `entries`: it waits for the plan's review. */
  const planned = (batchId: string, entries: readonly ReturnType<typeof entry>[]): void => {
    issue({ kind: 'route', batchId, recipe: 'mash', reason: 'label', source: 'label' });
    const ref = { batchId, stepId: 'plan', attempt: 1 };
    issue({ kind: 'record', event: eventBuilders['step.started']({ ...ref }) });
    const output = { status: 'done', summary: 'A plan', assumptions: [], subOrders: [...entries] };
    issue({ kind: 'finish', ...ref, ending: { kind: 'succeeded', output } });
    assert.equal(log.state().batches.get(batchId)?.lane.kind, 'stuck');
  };
  const planOrder = (...entries: ReturnType<typeof entry>[]): void => {
    issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
    planned('7-1', entries);
  };
  /** Batch web-`target` of acme/web#`target`, under Brewery issue 30, its plan waiting. */
  const planClaimed = (target: number): void => {
    const batchId = `web-${target}`;
    issue({ kind: 'order', batchId, order: { issue: target, repo: WEB } });
    const key = effectKey.encode({ batchId, effect: 'order.issue' });
    issue({ kind: 'record', event: eventBuilders['effect.applied']({ key, result: 30 }) });
    planned(batchId, [entry('api')]);
    api.issues[WEB] = [blockerIssue(target)];
    api.issues[BREWERY]?.push({ number: 30, labels: [], author: LOGIN, title: 'Claimed' });
  };

  const run = (
    argv: string[],
    overrides: Partial<CliContext> = {},
    reads: Partial<CliContext> = githubReadsOf(api),
  ): Promise<CliResult> =>
    runCli(argv, storeCliContext(store, recipes, { ...reads, now: () => at, ...overrides }));
  /** What reaches GitHub, but for the reads and writes of issues. */
  const withoutIssues = (): Partial<CliContext> => {
    const { issueMarks: _, ...rest } = githubReadsOf(api);
    return rest;
  };
  const approve = (
    target: string,
    blockers: readonly string[],
    overrides: Partial<CliContext> = {},
  ): Promise<CliResult> =>
    run(['approve', target, ...blockers.flatMap((each) => ['--blocked-by', each])], overrides);
  const approved = async (target: string, ...blockers: string[]): Promise<void> => {
    const result = await approve(target, blockers);
    assert.equal(result.exitCode, 0, result.stderr);
  };
  const recorded = () =>
    store
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'batch.approved' ? [event.blockedBy] : []));
  const refuses = async (result: Promise<CliResult>, saying: RegExp): Promise<void> => {
    const before = store.lastEventId();
    const { exitCode, stderr } = await result;
    assert.equal(exitCode, 1);
    assert.match(stderr, saying);
    assert.equal(store.lastEventId(), before);
  };

  const subIssuesOverApi = (): SubIssues => {
    const client = createGitHubClient({ exec: ghOver(api.fetch).exec });
    return githubSubIssues({ client, brewery: BREWERY, login: LOGIN });
  };
  /** Opens the sub-issues of the approved plans, as the driver does. */
  const openSubIssues = async (subIssues = subIssuesOverApi()): Promise<void> => {
    const driver = await openDriver({
      store,
      runner: { start: () => assert.fail('no attempt starts'), progress: () => undefined },
      recipes,
      clock: () => at,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      effects: planIssueEffects({ subIssues }),
      report: (notice) => notices.push(notice),
    });
    drivers.push(driver);
    await driver.applyEffects();
    driver.close();
    drivers.splice(drivers.indexOf(driver), 1);
  };
  const failed = () => notices.flatMap((each) => (each.kind === 'effect_failed' ? [each] : []));
  /** An intake pass with no free capacity, so it orders nothing. */
  const intakePass = async (): Promise<void> => {
    const client = createGitHubClient({ exec: ghOver(api.fetch).exec });
    await createIntake({
      log,
      brewery: BREWERY,
      tracker: githubTargetTracker(createGitHubReads(client)),
      claims: fakeGitHub().host,
      claimant: { brewery: BREWERY, login: LOGIN },
      authors: [LOGIN],
      repositories: [],
      capacity: 0,
      clock: () => at,
      report: () => {},
    }).poll();
  };
  const close = (repo: string, number: number): void => {
    const found = api.issue(repo, number);
    assert.ok(found !== undefined);
    found.state = 'closed';
  };
  const elsewhere = (number: number) => api.issue(BREWERY, number)?.blockedByElsewhere ?? [];
  const waits = (batchId = '7-1') => {
    const batch = log.state().batches.get(batchId);
    assert.ok(batch !== undefined);
    return planWaits(log.state(), batch).map(({ alias, issue }) => `${alias ?? ''}#${issue}`);
  };
  /** What `foedrum status` prints when the command reads nothing of GitHub. */
  const statusFromLedger = async (): Promise<string> =>
    (await run(['status'], {}, withoutIssues())).stdout;
  const status = async (overrides: Partial<CliContext> = {}): Promise<string> =>
    (await run(['status'], overrides)).stdout;

  describe('what approve refuses and records', () => {
    it('refuses the option at a human gate, which opens no sub-order, and approves it without', async () => {
      append(store, gateStop());
      await refuses(approve('100', ['api#12']), /batch b1 opens none/);
      await approved('100');
    });

    it("refuses the option for a sub-order's own plan, which opens no sub-order", async () => {
      planOrder(entry('api'));
      await approved('7');
      await openSubIssues();
      issue({
        kind: 'order',
        batchId: '8-1',
        order: { issue: 8 },
        parentBatchId: '7-1',
        plan: { batchId: '7-1', stepId: 'plan', attempt: 1, entry: 'api' },
      });
      planned('8-1', [entry('part')]);
      await refuses(approve('8', ['api#12']), /batch 8-1 opens none/);
    });

    it("takes it for a claimed order whose target issue has a sub-order's number", async () => {
      planOrder(entry('api'));
      await approved('7');
      await openSubIssues();
      assert.ok(log.state().subOrders.has(8));
      planClaimed(8);
      await approved('30', 'api#12');
    });

    it('records an issue named by an alias of the Brewery itself as an issue of the Brewery', async () => {
      planOrder(entry('api'));
      const repositories = { [BREWERY]: repositoryConfig({ alias: 'home' }) };
      const home = BreweryConfig.parse(breweryConfig({ brewery: BREWERY, repositories }));
      const config = () => home;
      await refuses(approve('7', ['home#7'], { config }), /home#7: it is the order itself/);
      const result = await approve('7', ['home#3'], { config });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepStrictEqual(recorded(), [[{ issue: 3 }]]);
    });

    it('takes an issue of a repository where foedrum.jsonc names no Brewery', async () => {
      planOrder(entry('api'));
      const config = () =>
        BreweryConfig.parse(
          breweryConfig({ repositories: { 'acme/api': repositoryConfig({ alias: 'api' }) } }),
        );
      const result = await approve('7', ['api#12'], { config });
      assert.equal(result.exitCode, 0, result.stderr);
    });

    it('refuses the option where nothing reaches GitHub', async () => {
      planOrder(entry('api'));
      await refuses(
        run(['approve', '7', '--blocked-by', 'api#12'], {}, withoutIssues()),
        /nothing here reaches GitHub/,
      );
    });

    it('refuses a command on issues in the same words', async () => {
      await refuses(run(['close', '3'], {}, withoutIssues()), /nothing here reaches GitHub/);
    });

    it('refuses an issue a person deleted', async () => {
      planOrder(entry('api'));
      answers.set('GET /repos/acme/api/issues/12', DELETED);
      await refuses(approve('7', ['api#12']), /--blocked-by api#12 was deleted/);
    });
  });

  describe('the links, once the awaited issue changed since the approval', () => {
    beforeEach(() => planOrder(entry('api')));

    it('links an issue closed since, and no longer says the plan waits for it', async () => {
      await approved('7', 'api#12');
      close('acme/api', 12);
      await openSubIssues();
      assert.deepStrictEqual(elsewhere(8), [{ repo: 'acme/api', number: 12 }]);
      assert.deepStrictEqual(waits(), []);
      assert.doesNotMatch(await statusFromLedger(), /waits for/);
    });

    it('links nothing to an issue deleted since, and the order is decomposed all the same', async () => {
      await approved('7', 'api#12');
      answers.set('GET /repos/acme/api/issues/12', DELETED);
      await openSubIssues();
      assert.deepStrictEqual(failed(), []);
      assert.deepStrictEqual(elsewhere(8), []);
      assert.deepStrictEqual(log.state().orders.get(7)?.subOrders, [8]);
      assert.deepStrictEqual(waits(), []);
    });

    for (const [what, since] of [
      ['closed', () => close('acme/api', 12)],
      ['deleted', () => answers.set('GET /repos/acme/api/issues/12', DELETED)],
    ] as const) {
      it(`takes a link it finds to an issue ${what} since as made, and waits no longer`, async () => {
        await approved('7', 'api#12');
        const real = subIssuesOverApi();
        // The link lands, and the run is told it did not.
        await openSubIssues({
          ...real,
          addBlockedBy: async (...args) => {
            await real.addBlockedBy(...args);
            answers.set('GET /repos/alice/brewery/issues/8/dependencies/blocked_by', SERVER_ERROR);
            throw new Error('killed');
          },
        });
        assert.equal(failed().length, 1);
        answers.clear();
        since();
        await openSubIssues();
        assert.equal(failed().length, 1);
        assert.deepStrictEqual(log.state().orders.get(7)?.subOrders, [8]);
        assert.deepStrictEqual(waits(), []);
      });
    }

    it('fails the link, and decomposes nothing, with a tracker that cannot link it', async () => {
      await approved('7', 'api#12');
      const { linkable: _, ...without } = subIssuesOverApi();
      await openSubIssues(without);
      assert.match(String(failed()[0]?.error), /cannot link to api#12/);
      assert.deepStrictEqual(log.state().orders.get(7)?.subOrders, []);
    });
  });

  describe('when the plan stops being said to wait, before a sub-order starts', () => {
    const opened = async (...blockers: string[]): Promise<void> => {
      planOrder(entry('api'), entry('ui', { ready: false, refinement: 'the look is open' }));
      await approved('7', ...blockers);
      await openSubIssues();
    };

    it('says it in status beside the sub-orders it holds', async () => {
      planOrder(entry('api'), entry('ui'));
      await approved('7', 'api#12');
      await openSubIssues();
      await intakePass();
      assert.match(await statusFromLedger(), /waits for api#12, sub-orders \(#8, #9\)/);
    });

    it('says it in status beside what else keeps the order open', async () => {
      await opened('api#12');
      assert.match(await statusFromLedger(), /keeps the order open \(#9\); .*waits for api#12/);
    });

    it('records at an intake pass with no free capacity that the issue closed', async () => {
      await opened('api#12');
      close('acme/api', 12);
      await intakePass();
      assert.deepStrictEqual(waits(), []);
      assert.doesNotMatch(await statusFromLedger(), /waits for/);
    });

    it('records that a person took the links off every sub-order, the issue still open', async () => {
      await opened('api#12');
      for (const number of [8, 9]) {
        const found = api.issue(BREWERY, number);
        assert.ok(found !== undefined);
        found.blockedByElsewhere = [];
        await intakePass();
        assert.deepStrictEqual(waits(), number === 8 ? ['api#12'] : []);
      }
    });

    it('records that a person took the link off the open sub-order, a closed one keeping its own', async () => {
      await opened('api#12');
      close(BREWERY, 8);
      const found = api.issue(BREWERY, 9);
      assert.ok(found !== undefined);
      found.blockedByElsewhere = [];
      await intakePass();
      assert.deepStrictEqual(elsewhere(8), [{ repo: 'acme/api', number: 12 }]);
      assert.deepStrictEqual(waits(), []);
    });

    it('records each issue apart, two that share a number', async () => {
      await opened('#3', 'api#3');
      close('acme/api', 3);
      await intakePass();
      assert.deepStrictEqual(waits(), ['#3']);
    });

    it('records nothing while the links cannot be read', async () => {
      await opened('api#12');
      close('acme/api', 12);
      answers.set('GET /repos/alice/brewery/issues/9/dependencies/blocked_by', SERVER_ERROR);
      await intakePass();
      assert.deepStrictEqual(waits(), ['api#12']);
    });

    it('records nothing before a sub-order is listed, which leaves no link to read', async () => {
      planOrder(entry('api'));
      await approved('7', 'api#12');
      close('acme/api', 12);
      await intakePass();
      assert.match(await statusFromLedger(), /waits for api#12/);
    });

    it('says in status only what could not be read, or is still open, as waited for', async () => {
      await opened('#3', 'api#12');
      close(BREWERY, 3);
      close('acme/api', 12);
      answers.set('GET /repos/acme/api/issues/12', SERVER_ERROR);
      const said = await status();
      assert.match(said, /waits for api#12\b/);
      assert.doesNotMatch(said, /#3\b/);
    });

    /** Plans and approves a second Brewery order, #40, and opens the sub-issues of both plans. */
    const openedBesideAnother = async (): Promise<void> => {
      planOrder(entry('api'));
      await approved('7', 'api#12');
      api.issues[BREWERY]?.push({ number: 40, labels: [], author: LOGIN, title: 'Another' });
      issue({ kind: 'order', batchId: '40-1', order: { issue: 40 } });
      planned('40-1', [entry('api')]);
      await approved('40', 'api#12');
      await openSubIssues();
    };
    const subOrderOf = (order: number): number => {
      const [number] = log.state().orders.get(order)?.subOrders ?? [];
      assert.ok(number !== undefined);
      return number;
    };

    it('still says it of a plan once a sub-order of another plan started', async () => {
      await openedBesideAnother();
      const started = subOrderOf(40);
      issue({
        kind: 'order',
        batchId: `${started}-1`,
        order: { issue: started },
        parentBatchId: '40-1',
        plan: { batchId: '40-1', stepId: 'plan', attempt: 1, entry: 'api' },
      });
      assert.deepStrictEqual(log.state().subOrders.get(started)?.batchIds, [`${started}-1`]);
      assert.deepStrictEqual(waits('40-1'), []);
      assert.deepStrictEqual(waits('7-1'), ['api#12']);
    });

    it('records a plan freed though an open sub-order of another plan is still blocked', async () => {
      await openedBesideAnother();
      const found = api.issue(BREWERY, subOrderOf(7));
      assert.ok(found !== undefined);
      found.blockedByElsewhere = [];
      await intakePass();
      assert.deepStrictEqual(waits('7-1'), []);
      assert.deepStrictEqual(waits('40-1'), ['api#12']);
    });

    it('says in status of an order only the issue that is still open, before any pass', async () => {
      planOrder(entry('api'));
      await approved('7', '#3', 'api#12');
      close('acme/api', 12);
      const said = (await run(['status', '7'])).stdout;
      assert.match(said, /waits for #3\b/);
      assert.doesNotMatch(said, /api#12/);
    });

    it('says in status what the ledger knows where GitHub cannot be asked', async () => {
      await opened('#3');
      close(BREWERY, 3);
      const issueMarks = () => assert.fail('no login');
      assert.match(await status({ issueMarks }), /waits for #3\b/);
      const { brewery: _, ...rest } = issuesConfig;
      assert.match(await status({ config: () => BreweryConfig.parse(rest) }), /waits for #3\b/);
    });

    it('says it on the status comment of a batch whose sub-issues are not open yet', async () => {
      planOrder(entry('api'));
      await approved('7', 'api#12');
      const batch = log.state().batches.get('7-1');
      assert.ok(batch !== undefined);
      const awaited = planWaits(log.state(), batch);
      const lines = renderStatus(batch, [], { awaited }).split('\n');
      assert.ok(
        lines.includes('🍺 **Running**: plan approved by a person (terminal), waits for api#12'),
        lines.join('\n'),
      );
      assert.ok(
        lines.includes(
          'Next: nothing to do; the sub-orders brew once what the plan waits for is closed, and each pull request comes to you to merge.',
        ),
        lines.join('\n'),
      );
    });

    it('says it on the status comment beside what else keeps the order open', async () => {
      await opened('api#12');
      const batch = log.state().batches.get('7-1');
      assert.ok(batch !== undefined);
      const awaited = planWaits(log.state(), batch);
      const subOrderPulls = batchRows(log.state(), batch);
      const lines = renderStatus(batch, [], { awaited, subOrderPulls }).split('\n');
      assert.ok(
        lines.includes(
          '🔔 **Waiting for you**: see to what keeps the order open; plan approved by a person (terminal), waits for api#12',
        ),
        lines.join('\n'),
      );
    });

    it('names the issues of an approval recorded on a batch with no plan', () => {
      append(store, gateStop());
      const ref = { batchId: 'b1', stepId: 'gate', attempt: 1 };
      const blockedBy = [{ issue: 3 }];
      append(store, [
        eventBuilders['batch.approved']({ ...ref, blockedBy }),
        eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests: [] }),
      ]);
      assert.deepStrictEqual(waits('b1'), ['#3']);
    });
  });

  it('marks the original of an evaluation as blocked though another repository’s issue of its number blocks it', async () => {
    const fake = fakeIssues();
    fake.issues.blockedBy = async () => [{ number: 31, id: 5, repo: WEB }];
    const deps: EvaluateDeps = {
      issues: fake.issues,
      restore: async () => {},
      log,
      now: () => at,
    };
    const changes = [{ path: 'brewers/planner.md', old: 'a', new: 'b' }];
    await evaluateText(deps, { original: 12, marker: '<!-- m -->', changes, wait: true });
    assert.ok(fake.events.includes('block 12 by 9031'), fake.events.join(' | '));
  });
});
