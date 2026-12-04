// What another driver does with the attempt of a driver that stalled (#1372, ADR 0529): its lease ran
// out, so the attempt is lost and scheduled again without spending an attempt, but the stalled
// driver's run may go on in its worktree, so the retry starts fresh instead of resuming there. Two
// drivers on one in-memory store, with the fake brewer runner: no process starts (ADR 0021).

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import { takeOver } from '../../src/engine/batch-leases.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';

const t0 = new Date('2026-10-15T12:00:00.000Z');
// Past the driver's lease of five minutes, within the attempt's deadline.
const later = new Date('2026-10-15T12:10:00.000Z');
const first = '0f8fad5b-d9cb-469f-a165-708677289500';
const second = '0f8fad5b-d9cb-469f-a165-708677289501';
const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan'], maxAttempts: 1 }),
});

describe('the attempt of a driver that stalled is retried by another driver (#1372)', () => {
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

  const open = async (owner: string, options: Partial<DriverOptions>): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner: fakeBrewerRunner({
        plan: [behave.hang({ lastProgressAt: t0, turnsWithoutProgress: 0 })],
      }),
      recipes,
      clock: () => t0,
      lock: () => fakeLock(owner),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager: fakeWorktrees() }],
      resumes: () => false,
      ...options,
    });
    drivers.push(driver);
    return driver;
  };

  const order = (): void => {
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, t0);
    intake.issue(
      { kind: 'route', batchId: 'b1', recipe: 'pint', reason: 'label', source: 'label' },
      t0,
    );
  };
  const startedEvents = () =>
    store.eventsAfter(0).flatMap(({ event }) => (event.type === 'step.started' ? [event] : []));

  // Whether the brewer's retries resume after a failure (`retryMode: resume`) makes no difference:
  // the stalled run has no report of its end.
  for (const resumes of [false, true]) {
    describe(`with the brewer's retries ${resumes ? 'resuming' : 'starting fresh'}`, () => {
      it('starts the retry of another driver fresh, since the stalled one may still run in its worktree', async () => {
        order();
        // The first driver starts plan#1, then stalls: it ticks no more, and its leases run out.
        const stalled = await open('cellar', { sessionId: () => first, resumes: () => resumes });
        await stalled.drive();
        const next = await open('session', {
          sessionId: () => second,
          clock: () => later,
          resumes: () => resumes,
        });
        await next.tick();
        await next.drive();
        const attempts = startedEvents();
        assert.deepStrictEqual(
          attempts.map(({ attempt }) => attempt),
          [1, 2],
        );
        assert.equal(attempts[1]?.session?.id, second);
        assert.equal(attempts[1]?.session?.resumes, undefined);
        assert.notEqual(next.state().batches.get('b1')?.lane.kind, 'stuck');
      });
    });
  }

  // Only a takeover to this driver that resumes this very step lets it resume where another
  // driver's lease ran out (ADR 0127, ADR 0529): each condition rejects on its own here.
  const minute = 60_000;
  const handovers = [
    {
      name: 'a takeover to this driver that resumes no step',
      owner: 'session',
      leaseMs: 20 * minute,
      resumes: undefined,
    },
    {
      name: 'a takeover to this driver that resumes another step',
      owner: 'session',
      leaseMs: 20 * minute,
      resumes: 'implement',
    },
    {
      name: 'a takeover to another driver that resumes this step',
      owner: 'resume-1',
      leaseMs: minute,
      resumes: 'plan',
    },
  ];
  for (const { name, owner, leaseMs, resumes } of handovers) {
    it(`starts the retry fresh after ${name}, the stalled driver's run may still go on`, async () => {
      order();
      const stalled = await open('cellar', { sessionId: () => first });
      await stalled.drive();
      const base = { batchId: 'b1', owner, by: 'ann', via: 'terminal', now: t0, leaseMs } as const;
      const handover = takeOver(intake, resumes === undefined ? base : { ...base, resumes });
      assert.equal(handover.kind, 'accepted');
      const next = await open('session', { sessionId: () => second, clock: () => later });
      await next.tick();
      await next.drive();
      const attempts = startedEvents();
      assert.deepStrictEqual(
        attempts.map(({ attempt }) => attempt),
        [1, 2],
      );
      assert.equal(attempts[1]?.session?.id, second);
      assert.equal(attempts[1]?.session?.resumes, undefined);
      assert.equal(
        attempts[1]?.session?.fallback,
        'plan#1 was lost under a driver that may still run',
      );
    });
  }

  // The lease of an attempt goes to the driver that started it last: a start of this driver that
  // expired an earlier lease of the same key says nothing of a lease another driver holds now
  // (ADR 0529).
  it('starts the retry fresh when this driver expired an earlier lease of the attempt that another driver holds now', async () => {
    order();
    const earlier = await open('cellar', { sessionId: () => first });
    await earlier.drive();
    let now = t0;
    // This driver's start expires the lease its earlier run left on plan#1.
    const next = await open('cellar', { sessionId: () => second, clock: () => now });
    store.withTransaction((tx) =>
      tx.putLease({
        attemptKey: attemptKey.encode({ batchId: 'b1', stepId: 'plan', attempt: 1 }),
        owner: 'session',
        expiresAt: new Date(t0.getTime() + 5 * minute),
      }),
    );
    now = later;
    await next.tick();
    await next.drive();
    const attempts = startedEvents();
    assert.deepStrictEqual(
      attempts.map(({ attempt }) => attempt),
      [1, 2],
    );
    assert.equal(attempts[1]?.session?.resumes, undefined);
    assert.equal(
      attempts[1]?.session?.fallback,
      'plan#1 was lost under a driver that may still run',
    );
  });

  // The lease is this driver's own, but its start did not expire it: it lapsed while a run of this
  // owner went on, a hung one, so that run may still use the worktree (ADR 0529).
  it('starts the retry fresh when the lease of the attempt is this driver’s own but its start did not expire it', async () => {
    let now = t0;
    const next = await open('cellar', { sessionId: () => second, clock: () => now });
    order();
    const hung = await open('cellar', { sessionId: () => first });
    await hung.drive();
    now = later;
    await next.tick();
    await next.drive();
    const attempts = startedEvents();
    assert.deepStrictEqual(
      attempts.map(({ attempt }) => attempt),
      [1, 2],
    );
    assert.equal(attempts[1]?.session?.id, second);
    assert.equal(attempts[1]?.session?.resumes, undefined);
    assert.equal(
      attempts[1]?.session?.fallback,
      'plan#1 was lost under a driver that may still run',
    );
  });

  it('resumes the session of the stalled driver in the worktree after a takeover to this driver that resumes this step', async () => {
    order();
    const stalled = await open('cellar', { sessionId: () => first });
    await stalled.drive();
    const handover = takeOver(intake, {
      batchId: 'b1',
      owner: 'session',
      by: 'ann',
      via: 'terminal',
      now: t0,
      leaseMs: 20 * minute,
      resumes: 'plan',
    });
    assert.equal(handover.kind, 'accepted');
    const next = await open('session', { sessionId: () => second, clock: () => later });
    await next.tick();
    await next.drive();
    const attempts = startedEvents();
    assert.deepStrictEqual(
      attempts.map(({ attempt }) => attempt),
      [1, 2],
    );
    assert.equal(attempts[1]?.session?.resumes, first);
  });
});
