// What the next serve does with the attempts a stop longer than their deadline cut off (ADR 1613,
// amending ADR 0529): the start expired their leases, so they are lost like those of a short stop,
// not Stuck on their deadline, and started again with a deadline from the start without a person
// and without spending an attempt. Drivers on one in-memory store, with the fake brewer runner.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import { type AttemptFacts, UNRESUMED_REASON } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { lostLeaseOwner, lostToStoppedDriver } from '../../src/engine/lost-reason.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { human } from '../helpers/event-sequences.ts';
import { type Behaviour, behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';

const t0 = new Date('2026-10-15T12:00:00.000Z');
const first = '0f8fad5b-d9cb-469f-a165-708677289500';
const second = '0f8fad5b-d9cb-469f-a165-708677289501';
const folder = join('work', 'acme.app', 'attempts', 'b1', 'plan', '1');
// The step's deadline is an hour and a lease lasts 5 minutes: a night off is far past both, two
// minutes is inside both, so the lease is still alive when the next serve starts.
const night = new Date(t0.getTime() + 8 * hour);
const shortly = new Date(t0.getTime() + 2 * 60_000);
// One attempt only: what a stop cuts off has no other to go on with, unless it is not counted.
const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan'], maxAttempts: 1 }),
});

/** What the runner saw when claude answered the resume with a result before its init. */
const unresumed = (): Behaviour => {
  const facts: AttemptFacts = {
    exit: { kind: 'exited', code: 1 },
    outDoc: undefined,
    denials: 0,
    deniedTools: [],
    turns: 0,
    unresumed: 'no conversation found with that session id',
  };
  return { kind: 'settle', facts };
};

describe('the attempt a stop longer than its deadline cut off is started again by the next driver (#1613)', () => {
  let store: EventStore;
  let intake: CommandLog;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    intake = createCommandLog({ store, recipes });
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  /** A driver of the Cellar's owner, whose attempts run until it closes; more options as given. */
  const open = async (options: Partial<DriverOptions> = {}): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner: fakeBrewerRunner({
        plan: [behave.hang({ lastProgressAt: t0, turnsWithoutProgress: 0 })],
      }),
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager: fakeWorktrees() }],
      sessionId: () => second,
      resumes: () => false,
      ...options,
    });
    drivers.push(driver);
    return driver;
  };

  /** Orders batch b1 and routes it to the recipe at t0: its plan#1 is scheduled. */
  const orderB1 = (): void => {
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, t0);
    intake.issue(
      { kind: 'route', batchId: 'b1', recipe: 'pint', reason: 'label', source: 'label' },
      t0,
    );
  };

  /** A serve that started plan#1 of batch b1 at t0 and stopped: its lease is left to run out. */
  const stoppedServe = async (options: Partial<DriverOptions> = {}): Promise<void> => {
    orderB1();
    const earlier = await open({ sessionId: () => first, ...options });
    await earlier.drive();
    earlier.close();
  };

  /** The next serve, `restartedAt`: its start expires the leases of the one before, its first tick loses them. */
  const nextServe = async (
    restartedAt: Date,
    options: Partial<DriverOptions> = {},
  ): Promise<Driver> => {
    const driver = await open({ clock: () => restartedAt, ...options });
    await driver.tick();
    await driver.drive();
    return driver;
  };

  const startedEvents = () =>
    store.eventsAfter(0).flatMap(({ event }) => (event.type === 'step.started' ? [event] : []));
  const stuckEvents = () =>
    store.eventsAfter(0).flatMap(({ event }) => (event.type === 'batch.stuck' ? [event] : []));

  it('resumes the session of the cut-off attempt in its worktree, with the batch not Stuck on its deadline', async () => {
    await stoppedServe();
    const driver = await nextServe(night);
    const attempts = startedEvents();
    assert.deepStrictEqual(
      attempts.map(({ attempt }) => attempt),
      [1, 2],
    );
    assert.deepStrictEqual(attempts[1]?.session, {
      id: first,
      agent: 'claude_sub',
      resumes: first,
      worktree: folder,
    });
    assert.deepStrictEqual(stuckEvents(), []);
    assert.equal(driver.state().batches.get('b1')?.lane.kind, 'brewing');
  });

  it('records the cut-off attempt as lost to the stopped driver, which spends no attempt', async () => {
    await stoppedServe();
    await nextServe(night);
    const lost = store
      .eventsAfter(0)
      .flatMap(({ event }) =>
        event.type === 'step.finished' && event.attempt === 1 ? [event.outcome] : [],
      );
    assert.equal(lost.length, 1);
    assert.ok(lost[0] !== undefined && lostToStoppedDriver(lost[0]), JSON.stringify(lost[0]));
    assert.equal(lost[0]?.kind === 'failed' && lostLeaseOwner(lost[0].reason), 'cellar');
  });

  it('schedules the next attempt as a retry with a deadline counted from the start, with no command of a person', async () => {
    await stoppedServe();
    await nextServe(night);
    const scheduled = store
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'step.scheduled' ? [event] : []));
    assert.deepStrictEqual(
      scheduled.map(({ attempt, retry, deadlineAt }) => [attempt, retry, deadlineAt]),
      [
        [1, undefined, new Date(t0.getTime() + hour).toISOString()],
        [2, true, new Date(night.getTime() + hour).toISOString()],
      ],
    );
  });

  it('starts a check step again from zero, as a step that runs no brewer, with the batch not Stuck', async () => {
    const check = { brews: () => false };
    await stoppedServe(check);
    const driver = await nextServe(night, check);
    const attempts = startedEvents();
    assert.deepStrictEqual(
      attempts.map(({ attempt }) => attempt),
      [1, 2],
    );
    assert.equal(attempts[1]?.session, undefined);
    assert.deepStrictEqual(stuckEvents(), []);
    assert.equal(driver.state().batches.get('b1')?.lane.kind, 'brewing');
  });

  it('spends no attempt on a resume that claude cannot do, and starts the attempt after it fresh', async () => {
    await stoppedServe();
    const driver = await nextServe(night, {
      runner: fakeBrewerRunner({ plan: [unresumed(), behave.succeed()] }),
    });
    const attempts = startedEvents();
    assert.deepStrictEqual(
      attempts.map(({ attempt }) => attempt),
      [1, 2, 3],
    );
    assert.equal(attempts[1]?.session?.resumes, first, 'plan#2 asked to resume the session');
    assert.equal(attempts[2]?.session?.resumes, undefined, 'plan#3 starts fresh');
    assert.deepStrictEqual(stuckEvents(), []);
    const failure = store
      .eventsAfter(0)
      .flatMap(({ event }) =>
        event.type === 'step.finished' && event.attempt === 2 ? [event] : [],
      );
    assert.match(
      failure[0]?.outcome.kind === 'failed' ? failure[0].outcome.reason : '',
      new RegExp(`^${UNRESUMED_REASON}no conversation found`),
    );
    assert.notEqual(driver.state().batches.get('b1')?.lane.kind, 'stuck');
  });

  it('leaves a batch a person cancelled while the serve was stopped cancelled, with no attempt started: regression test', async () => {
    await stoppedServe();
    intake.issue({ kind: 'cancel', batchId: 'b1', ...human }, new Date(t0.getTime() + 60_000));
    const driver = await nextServe(night);
    assert.equal(driver.state().batches.get('b1')?.lane.kind, 'cancelled');
    assert.deepStrictEqual(
      startedEvents().map(({ attempt }) => attempt),
      [1],
    );
    assert.deepStrictEqual(stuckEvents(), []);
  });

  it('leaves a batch a person typed retry for while the serve was stopped to the one automatic retry', async () => {
    await stoppedServe();
    // The batch is brewing, not Stuck, so there is nothing for a person's retry to do.
    const typed = intake.issue(
      { kind: 'retry', batchId: 'b1', ...human },
      new Date(t0.getTime() + 60_000),
    );
    assert.equal(typed.kind, 'refused', JSON.stringify(typed));
    const driver = await nextServe(night);
    assert.deepStrictEqual(
      startedEvents().map(({ attempt }) => attempt),
      [1, 2],
    );
    assert.deepStrictEqual(stuckEvents(), []);
    assert.equal(driver.state().batches.get('b1')?.lane.kind, 'brewing');
  });

  it('starts an attempt that was scheduled and never started with a deadline from the start, not Stuck on the one it had: regression test', async () => {
    // No serve ran since the order: its plan#1 waited with a deadline an hour after t0.
    orderB1();
    const driver = await nextServe(night);
    assert.deepStrictEqual(
      startedEvents().map(({ attempt }) => attempt),
      [1],
    );
    const rescheduled = store
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'step.rescheduled' ? [event.deadlineAt] : []));
    assert.deepStrictEqual(rescheduled, [new Date(night.getTime() + hour).toISOString()]);
    assert.deepStrictEqual(stuckEvents(), []);
    assert.equal(driver.state().batches.get('b1')?.lane.kind, 'brewing');
  });

  /** The reasons the batch went Stuck for, in the order recorded. */
  const stuckReasons = () => stuckEvents().map(({ reason }) => reason.kind);

  it("makes the batch Stuck on its deadline when the lease that ran out is another driver's, not one this start expired: regression test", async () => {
    await stoppedServe();
    // Owner `session` starts at night: its start expires only its own leases, not `cellar`'s.
    const driver = await nextServe(night, { lock: () => fakeLock('session') });
    assert.deepStrictEqual(stuckReasons(), ['deadline_passed']);
    assert.deepStrictEqual(
      startedEvents().map(({ attempt }) => attempt),
      [1],
    );
    assert.equal(driver.state().batches.get('b1')?.lane.kind, 'stuck');
  });

  it("makes the batch Stuck on its deadline when the lease is this driver's own but its start did not expire it: regression test", async () => {
    // The driver starts first; the attempt it runs afterwards, a hung one, is not expired by that start.
    let now = t0;
    const next = await open({ clock: () => now });
    orderB1();
    const hung = await open({ sessionId: () => first });
    await hung.drive();
    now = night;
    await next.tick();
    await next.drive();
    assert.deepStrictEqual(stuckReasons(), ['deadline_passed']);
    assert.deepStrictEqual(
      startedEvents().map(({ attempt }) => attempt),
      [1],
    );
  });

  it("makes the batch Stuck on its deadline when the run is this process's own, started after its start expired a lease on the same attempt", async () => {
    // A serve took plan#1's lease and died before it recorded the start: its lease is left on an
    // attempt still scheduled, and this driver's start expires it.
    orderB1();
    store.withTransaction((tx) =>
      tx.putLease({
        attemptKey: attemptKey.encode({ batchId: 'b1', stepId: 'plan', attempt: 1 }),
        owner: 'cellar',
        expiresAt: new Date(t0.getTime() + 5 * 60_000),
      }),
    );
    let now = t0;
    // This process starts plan#1 itself under a new lease of the same key and owner; its run dies
    // without a word, so nothing renews that lease.
    const driver = await open({
      clock: () => now,
      runner: fakeBrewerRunner({ plan: [behave.lost()] }),
    });
    await driver.tick();
    await driver.drive();
    assert.deepStrictEqual(
      startedEvents().map(({ attempt }) => attempt),
      [1],
    );
    now = night;
    await driver.tick();
    await driver.drive();
    assert.deepStrictEqual(stuckReasons(), ['deadline_passed']);
    assert.deepStrictEqual(
      startedEvents().map(({ attempt }) => attempt),
      [1],
    );
    assert.equal(driver.state().batches.get('b1')?.lane.kind, 'stuck');
  });

  it('makes the batch Stuck on its deadline when another driver holds the lease now that this start expired an earlier one of: regression test', async () => {
    orderB1();
    const earlier = await open({ sessionId: () => first });
    await earlier.drive();
    let now = t0;
    // This driver's start expires the lease the earlier run left on plan#1.
    const next = await open({ clock: () => now });
    store.withTransaction((tx) =>
      tx.putLease({
        attemptKey: attemptKey.encode({ batchId: 'b1', stepId: 'plan', attempt: 1 }),
        owner: 'session',
        expiresAt: new Date(t0.getTime() + 5 * 60_000),
      }),
    );
    now = night;
    await next.tick();
    await next.drive();
    assert.deepStrictEqual(stuckReasons(), ['deadline_passed']);
    assert.deepStrictEqual(
      startedEvents().map(({ attempt }) => attempt),
      [1],
    );
  });

  it('resumes the session of an attempt cut off by a stop shorter than its lease: regression test', async () => {
    await stoppedServe();
    const driver = await nextServe(shortly);
    const attempts = startedEvents();
    assert.deepStrictEqual(
      attempts.map(({ attempt }) => attempt),
      [1, 2],
    );
    assert.deepStrictEqual(attempts[1]?.session, {
      id: first,
      agent: 'claude_sub',
      resumes: first,
      worktree: folder,
    });
    assert.notEqual(driver.state().batches.get('b1')?.lane.kind, 'stuck');
  });

  it('starts a check step again from zero after a stop shorter than its lease: regression test', async () => {
    const check = { brews: () => false };
    await stoppedServe(check);
    await nextServe(shortly, check);
    const attempts = startedEvents();
    assert.deepStrictEqual(
      attempts.map(({ attempt }) => attempt),
      [1, 2],
    );
    assert.equal(attempts[1]?.session, undefined);
  });
});
