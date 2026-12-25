// The start of an attempt, at the refusals and fallbacks no other driver test reaches: the real
// driver over an in-memory store, a runner the test ends by hand, and fakes of the worktree manager
// and the merge; then, on its own dependencies, the guards no driver run reaches.
// Design: docs/design/engine/drivers.md.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type AttemptRef, attemptKey } from '../../src/engine/attempt-key.ts';
import { type BaseMerge, baseMergeKey } from '../../src/engine/base-merge.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import {
  type Driver,
  type DriverNotice,
  type DriverOptions,
  openDriver,
} from '../../src/engine/driver.ts';
import { type AttemptStartsOptions, createAttemptStarts } from '../../src/engine/driver-starts.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeWorktreeMerge, fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { succeeded } from '../helpers/hand-driven.ts';

const now = new Date('2026-12-24T12:00:00.000Z');
const BASE = 'b'.repeat(40);
const SESSION = '0f8fad5b-d9cb-469f-a165-708677289500';
const plan: AttemptRef = { batchId: 'b1', stepId: 'plan', attempt: 1 };
const implement: AttemptRef = { batchId: 'b1', stepId: 'implement', attempt: 1 };
const recipes = fakeRecipes({
  half: fakeRecipe({ steps: ['plan'] }),
  merged: fakeRecipe({ steps: ['implement'], merges: ['implement'], pullRequests: [] }),
  ale: fakeRecipe({
    steps: ['plan', 'open'],
    actions: { open: 'openPullRequest' },
    pullRequests: [],
  }),
});

/** A runner whose attempts run until the test ends them. */
const handRunner = () => {
  const running = new Map<string, (end: AttemptEnd) => void>();
  const runner: BrewerRunner = {
    start: ({ ref }) => ({
      ended: new Promise<AttemptEnd>((resolve) => running.set(attemptKey.encode(ref), resolve)),
      stop: () => {},
    }),
    progress: () => undefined,
  };
  const end = (ref: AttemptRef, ending: Ending, more: Partial<AttemptEnd> = {}): void => {
    const resolve = running.get(attemptKey.encode(ref));
    assert.ok(resolve, 'the attempt runs');
    resolve({ ...more, ending });
  };
  return { runner, end };
};

/** Two repositories, so that a Brewery order's attempt runs in checkouts. */
const app = () => ({
  repo: 'acme/app',
  base: 'origin/main',
  manager: fakeWorktrees({ root: 'app' }),
});
const web = () => ({
  repo: 'acme/web',
  base: 'origin/main',
  manager: fakeWorktrees({ root: 'web' }),
});

describe('openDriver: the start of an attempt', () => {
  let store: EventStore;
  let intake: CommandLog;
  const drivers: Driver[] = [];
  const notices: DriverNotice[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    intake = createCommandLog({ store, recipes });
    notices.length = 0;
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const order = (recipe: string): void => {
    assert.equal(
      intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now).kind,
      'accepted',
    );
    const route = {
      kind: 'route',
      batchId: 'b1',
      recipe,
      reason: 'label',
      source: 'label',
    } as const;
    assert.equal(intake.issue(route, now).kind, 'accepted');
  };
  const cancel = (): void => {
    const command = { kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' } as const;
    assert.equal(intake.issue(command, now).kind, 'accepted');
  };
  const open = async (options: Partial<DriverOptions>) => {
    const hand = handRunner();
    const driver = await openDriver({
      store,
      runner: hand.runner,
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      report: (notice) => notices.push(notice),
      ...options,
    });
    drivers.push(driver);
    return { driver, hand };
  };
  const attemptOf = (driver: Driver, { stepId, attempt }: AttemptRef) =>
    driver.state().batches.get('b1')?.steps.get(stepId)?.attempts.get(attempt);
  const outcomeOf = (driver: Driver, ref: AttemptRef) => {
    const found = attemptOf(driver, ref);
    return found?.phase === 'finished' ? found.outcome : undefined;
  };
  const sessionOf = (driver: Driver, ref: AttemptRef) => {
    const found = attemptOf(driver, ref);
    return found?.phase === 'started' ? found.session : undefined;
  };
  const crashed: Ending = { kind: 'failed', retryable: true, reason: 'claude crashed' };
  const init = {
    session: { sessionId: SESSION, model: 'claude-sonnet-5-5', claudeVersion: '2.1.301' },
  };

  it('lets the lease go when the batch was cancelled while its checkouts were made', async () => {
    order('half');
    const first = app();
    const checkout = first.manager.checkout.bind(first.manager);
    first.manager.checkout = async (...args) => {
      cancel();
      return checkout(...args);
    };
    const { driver } = await open({ worktrees: [first, web()], reads: () => true });
    await driver.drive();
    assert.equal(attemptOf(driver, plan)?.phase, 'scheduled');
    assert.deepStrictEqual(store.currentLeases(now), []);
  });

  it('fails the attempt retryably when a repository cannot be checked out', async () => {
    order('half');
    const { checkout: _, ...manager } = fakeWorktrees({ root: 'web' });
    const { driver } = await open({
      worktrees: [app(), { ...web(), manager }],
      reads: () => true,
    });
    await driver.drive();
    assert.deepStrictEqual(outcomeOf(driver, plan), {
      kind: 'failed',
      retryable: true,
      reason: 'the attempt could not get its checkouts: acme/web cannot be checked out here',
    });
  });

  it('starts fresh, saying why, when the session holds no checkout of a repository the Brewery lists now', async () => {
    order('half');
    const worktrees = [app(), web()];
    const { driver, hand } = await open({ worktrees, reads: () => true, resumes: () => true });
    await driver.drive();
    hand.end(plan, crashed, init);
    worktrees.push({ ...web(), repo: 'acme/api' });
    await driver.drive();
    const session = sessionOf(driver, { ...plan, attempt: 2 });
    assert.equal(session?.resumes, undefined);
    assert.equal(
      session?.fallback,
      'the worktree of plan#1 could not be recreated: no checkout of acme/api was recorded',
    );
  });

  it('starts fresh, saying why, when the session ran in a worktree and the Brewery now takes checkouts', async () => {
    order('half');
    const worktrees = [app()];
    const { driver, hand } = await open({ worktrees, reads: () => true, resumes: () => true });
    await driver.drive();
    hand.end(plan, crashed, init);
    worktrees.push(web());
    await driver.drive();
    const session = sessionOf(driver, { ...plan, attempt: 2 });
    assert.equal(session?.resumes, undefined);
    assert.equal(session?.fallback, 'the worktree of plan#1 cannot be recreated here');
  });

  it('fails a turn overrun for good, saying why, when the attempt before it has no session to resume', async () => {
    order('half');
    const { driver, hand } = await open({ worktrees: [app()], brews: () => false });
    await driver.drive();
    hand.end(plan, { kind: 'failed', retryable: true, reason: 'too long', overran: 'turns' });
    await driver.drive();
    assert.deepStrictEqual(outcomeOf(driver, { ...plan, attempt: 2 }), {
      kind: 'failed',
      retryable: false,
      reason:
        'the turn budget ran out, and its session cannot be resumed: plan#1 has no session to resume',
    });
  });

  it('lets the lease go when the attempt finished elsewhere while its base was merged', async () => {
    order('merged');
    const merge: BaseMerge = {
      base: 'main',
      push: { baseTip: async () => BASE, isAncestor: async (commit, of) => commit === of },
      worktree: {
        ...fakeWorktreeMerge(),
        merge: async () => {
          const finish = { kind: 'finish', ...implement, ending: succeeded } as const;
          assert.equal(intake.issue(finish, now).kind, 'accepted');
          throw new Error('the merge broke');
        },
      },
    };
    const { driver } = await open({ worktrees: [{ ...app(), merge }] });
    await driver.drive();
    assert.equal(outcomeOf(driver, implement)?.kind, 'succeeded');
    assert.deepStrictEqual(store.currentLeases(now), []);
  });

  it('lets a done stand when the repository has no merge to read its kept conflict with', async () => {
    order('merged');
    const { driver, hand } = await open({ worktrees: [app()] });
    await driver.drive();
    const key = effectKey.encode(baseMergeKey(implement));
    const kept = { files: [{ path: 'a.ts', status: 'both modified' }], more: 0 };
    const event = eventBuilders['effect.applied']({ key, result: { base: BASE, kept } });
    assert.equal(intake.issue({ kind: 'record', event }, now).kind, 'accepted');
    hand.end(implement, succeeded);
    await driver.drive();
    assert.equal(outcomeOf(driver, implement)?.kind, 'succeeded');
  });

  it('does not run an action whose start is refused', async () => {
    order('ale');
    const { driver, hand } = await open({
      // The last read before a start: the batch ends between it and the record of the start.
      headCheck: async (batch) => {
        if (batch.steps.has('open')) cancel();
        return undefined;
      },
    });
    await driver.drive();
    hand.end(plan, succeeded);
    await driver.drive();
    assert.equal(attemptOf(driver, { ...plan, stepId: 'open' })?.phase, 'scheduled');
    assert.deepStrictEqual(
      notices.flatMap((notice) => (notice.kind === 'refused' ? [notice.command.kind] : [])),
      ['record'],
    );
  });
});

describe('createAttemptStarts: a batch the state no longer holds as the driver saw it', () => {
  let store: EventStore;
  let intake: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    intake = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  /** The starts over `worktrees`, recording each ending of an attempt that did not start. */
  const startsOf = (
    worktrees: AttemptStartsOptions['worktrees'],
    heartbeat = () => {},
    known: AttemptStartsOptions['recipes'] = recipes,
  ) => {
    const unrun: Ending[] = [];
    const attempts = createAttemptStarts({
      state: intake.state,
      store,
      clock: () => now,
      owner: 'cellar',
      openedAt: now.getTime(),
      expired: [],
      recipes: known,
      worktrees,
      brews: () => false,
      reads: () => true,
      resumes: () => false,
      limits: () => defaultLimits,
      sessionId: () => SESSION,
      agent: () => 'claude_sub',
      actions: undefined,
      attemptOf: () => undefined,
      interactive: () => false,
      runs: new Set<string>(),
      startedHere: new Set<string>(),
      recordStart: () => true,
      endUnrun: (_ref, _key, _started, ending) => {
        unrun.push(ending);
        return false;
      },
      issue: () => true,
      heartbeat,
      leaseOwner: () => undefined,
      leaseAttempt: () => {},
      releaseAttempt: () => {},
      ledger: { find: () => undefined, record: () => {} },
      withinDeadline: (_key, work) => work(new AbortController().signal),
    });
    return { attempts, unrun };
  };
  const start = (worktrees: AttemptStartsOptions['worktrees']) => {
    const { attempts, unrun } = startsOf(worktrees);
    return attempts.startAttempt(plan, attemptKey.encode(plan)).then((ran) => ({ ran, unrun }));
  };

  it('fails the attempt of an unknown batch, making no worktree', async () => {
    const only = app();
    const { ran, unrun } = await start([only]);
    assert.equal(ran, false);
    assert.deepStrictEqual(unrun, [
      {
        kind: 'failed',
        retryable: true,
        reason: 'the attempt could not get its worktree: no batch b1',
      },
    ]);
    assert.deepStrictEqual(only.manager.calls, []);
  });

  it('fails the attempt of an unknown batch in checkouts, making none', async () => {
    const first = app();
    const { ran, unrun } = await start([first, web()]);
    assert.equal(ran, false);
    assert.deepStrictEqual(unrun, [
      {
        kind: 'failed',
        retryable: true,
        reason: 'the attempt could not get its checkouts: no batch b1',
      },
    ]);
    assert.deepStrictEqual(first.manager.calls, []);
  });

  it('merges no base for a batch that has no recipe', async () => {
    const order = { kind: 'order', batchId: 'b1', order: { issue: 1 } } as const;
    assert.equal(intake.issue(order, now).kind, 'accepted');
    const merge: BaseMerge = {
      base: 'main',
      push: { baseTip: async () => BASE, isAncestor: async () => false },
      worktree: fakeWorktreeMerge(),
    };
    let beats = 0;
    // A lookup that answers with a merging recipe whatever it is asked: a batch with no recipe
    // must not ask it.
    const merging = fakeRecipe({ steps: ['plan'], merges: ['plan'], pullRequests: [] });
    const { attempts } = startsOf([{ ...app(), merge }], () => beats++, { find: () => merging });
    assert.equal(await attempts.startAttempt(plan, attemptKey.encode(plan)), true);
    assert.equal(beats, 0, 'no merge was begun');
  });
});
