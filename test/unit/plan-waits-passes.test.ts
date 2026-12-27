// What an intake pass does with a plan approved with `--blocked-by` when its Brewery listing and the
// driver's tick overlap, and when every sub-issue closed before one started. The fake GitHub API
// and the real adapters over it: no process starts and nothing reaches the network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runCli } from '../../src/cli/run.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createIntake, type TargetTracker } from '../../src/engine/intake.ts';
import { planIssueEffects } from '../../src/engine/plan-issues.ts';
import { planWaits } from '../../src/engine/plan-waits.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { SubIssues } from '../../src/engine/sub-issues.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { githubSubIssues } from '../../src/github/sub-issues.ts';
import { githubTargetTracker } from '../../src/github/tracker.ts';
import { BREWERY, LOGIN } from '../helpers/barkeeper-issues.ts';
import { blockerIssue, githubReadsOf } from '../helpers/blocked-approval.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { type FakeGitHubApi, fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { subOrder } from '../helpers/mash-plan.ts';

const at = new Date('2026-10-31T09:00:00.000Z');
const recipes = fakeRecipes({ mash: fakeRecipe({ steps: ['plan'], pullRequests: [] }) });
const entry = (id: string, more: { ready?: false; refinement?: string } = {}) => ({
  ...subOrder(id),
  dependencies: [],
  ...more,
});

describe('an intake pass over a plan approved with --blocked-by (#2370)', () => {
  let store: EventStore;
  let log: CommandLog;
  let api: FakeGitHubApi;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    api = fakeGitHubApi({
      login: LOGIN,
      issues: {
        [BREWERY]: [{ number: 7, labels: [], author: LOGIN, title: 'Order' }],
        'acme/api': [blockerIssue(12)],
      },
    });
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const issue = (command: Parameters<CommandLog['issue']>[0]): void => {
    const decision = log.issue(command, at);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  };
  /** Plans and approves order 7 with `entries`, waiting for acme/api#12. */
  const approved = async (...entries: ReturnType<typeof entry>[]): Promise<void> => {
    issue({ kind: 'order', batchId: '7-1', order: { issue: 7 } });
    issue({ kind: 'route', batchId: '7-1', recipe: 'mash', reason: 'label', source: 'label' });
    const ref = { batchId: '7-1', stepId: 'plan', attempt: 1 };
    issue({ kind: 'record', event: eventBuilders['step.started']({ ...ref }) });
    const output = { status: 'done', summary: 'A plan', assumptions: [], subOrders: entries };
    issue({ kind: 'finish', ...ref, ending: { kind: 'succeeded', output } });
    const result = await runCli(
      ['approve', '7', '--blocked-by', 'api#12'],
      storeCliContext(store, recipes, { ...githubReadsOf(api), now: () => at }),
    );
    assert.equal(result.exitCode, 0, result.stderr);
  };
  const subIssuesOverApi = (): SubIssues =>
    githubSubIssues({
      client: createGitHubClient({ exec: ghOver(api.fetch).exec }),
      brewery: BREWERY,
      login: LOGIN,
    });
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
      report: () => {},
    });
    drivers.push(driver);
    await driver.applyEffects();
    driver.close();
    drivers.splice(drivers.indexOf(driver), 1);
  };
  /**
   * One intake pass with `capacity` free places, over the fake API, where `listing` runs once the
   * Brewery's issues are listed and may make the listing older than the ledger.
   */
  const pass = async (
    capacity: number,
    listing: (repo: string) => Promise<void> = async () => {},
  ): Promise<void> => {
    const reads = githubTargetTracker(
      createGitHubReads(createGitHubClient({ exec: ghOver(api.fetch).exec })),
    );
    const tracker: TargetTracker = {
      ...reads,
      issues: async (repo, filter, signal) => {
        const found = await reads.issues(repo, filter, signal);
        await listing(repo);
        return found;
      },
    };
    await createIntake({
      log,
      brewery: BREWERY,
      tracker,
      claims: fakeGitHub().host,
      claimant: { brewery: BREWERY, login: LOGIN },
      authors: [LOGIN],
      repositories: [],
      capacity,
      clock: () => at,
      report: () => {},
    }).poll();
  };
  const waits = (): string[] => {
    const batch = log.state().batches.get('7-1');
    assert.ok(batch !== undefined);
    return planWaits(log.state(), batch).map(
      ({ alias, issue: number }) => `${alias ?? ''}#${number}`,
    );
  };
  const close = (number: number): void => {
    const found = api.issue(BREWERY, number);
    assert.ok(found !== undefined);
    found.state = 'closed';
  };

  it('starts no sub-order whose link the tick added after the pass listed the Brewery', async () => {
    await approved(entry('api'));
    const real = subIssuesOverApi();
    // The sub-issue is there, its link is not: what the tick has done when the pass lists.
    await openSubIssues({
      ...real,
      addBlockedBy: async () => {
        throw new Error('killed');
      },
    });
    assert.deepStrictEqual(log.state().orders.get(7)?.subOrders, []);
    await pass(5, async (repo) => {
      if (repo === BREWERY) await openSubIssues();
    });
    assert.deepStrictEqual(log.state().orders.get(7)?.subOrders, [8]);
    assert.deepStrictEqual([...log.state().batches.keys()], ['7-1']);
  });

  it('starts the sub-order once the issue closed', async () => {
    await approved(entry('api'));
    await openSubIssues();
    const found = api.issue('acme/api', 12);
    assert.ok(found !== undefined);
    found.state = 'closed';
    await pass(5);
    assert.deepStrictEqual([...log.state().batches.keys()], ['7-1', '8-1']);
  });

  it('records no wait ended for a sub-order the tick decomposed after the pass listed', async () => {
    await approved(entry('api'));
    await pass(0, async (repo) => {
      if (repo === BREWERY) await openSubIssues();
    });
    assert.deepStrictEqual(log.state().orders.get(7)?.subOrders, [8]);
    assert.deepStrictEqual(waits(), ['api#12']);
  });

  it('stops saying the plan waits once every sub-issue closed before one started', async () => {
    await approved(entry('api'), entry('ui'));
    await openSubIssues();
    assert.deepStrictEqual(waits(), ['api#12']);
    close(8);
    close(9);
    await pass(0);
    assert.deepStrictEqual(waits(), []);
  });

  it('records no wait ended while the Brewery cannot be listed', async () => {
    await approved(entry('api'));
    await openSubIssues();
    close(8);
    const reads = githubTargetTracker(
      createGitHubReads(createGitHubClient({ exec: ghOver(api.fetch).exec })),
    );
    await createIntake({
      log,
      brewery: BREWERY,
      tracker: {
        ...reads,
        issues: async () => {
          throw new Error('listing failed');
        },
      },
      claims: fakeGitHub().host,
      claimant: { brewery: BREWERY, login: LOGIN },
      authors: [LOGIN],
      repositories: [],
      capacity: 0,
      clock: () => at,
      report: () => {},
    }).poll();
    assert.deepStrictEqual(waits(), ['api#12']);
  });
});
