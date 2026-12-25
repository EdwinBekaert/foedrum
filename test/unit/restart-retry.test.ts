// What the next serve does with the attempts a restart cut off: the lease of an attempt
// whose driver stopped ran out, so the attempt is lost, and it is started again without a person
// and without spending an attempt of its step. A brewer's resumes its session in its worktree; any
// other starts fresh. Drivers on one in-memory store, with the fake brewer runner.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, type DriverOptions, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { human } from '../helpers/event-sequences.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';

const t0 = new Date('2026-10-15T12:00:00.000Z');
const first = '0f8fad5b-d9cb-469f-a165-708677289500';
const second = '0f8fad5b-d9cb-469f-a165-708677289501';
const folder = join('work', 'acme.app', 'attempts', 'b1', 'plan', '1');
// One attempt only: what a restart cuts off has no other to go on with, unless it is not counted.
const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan'], maxAttempts: 1 }),
});

describe('the attempt a restart cut off is started again by the next driver (#1372)', () => {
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

  /** A serve that started plan#1 of batch b1 and stopped: its lease is left to run out. */
  const stoppedServe = async (options: Partial<DriverOptions> = {}): Promise<void> => {
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, t0);
    intake.issue(
      { kind: 'route', batchId: 'b1', recipe: 'pint', reason: 'label', source: 'label' },
      t0,
    );
    const earlier = await open({ sessionId: () => first, ...options });
    await earlier.drive();
    earlier.close();
  };

  /** The next serve: its start expires the leases of the one before, its first tick loses them. */
  const nextServe = async (options: Partial<DriverOptions> = {}): Promise<Driver> => {
    const driver = await open(options);
    await driver.tick();
    await driver.drive();
    return driver;
  };

  const startedEvents = () =>
    store.eventsAfter(0).flatMap(({ event }) => (event.type === 'step.started' ? [event] : []));

  it('resumes the session of the cut-off attempt in its worktree, though the step has no attempt left', async () => {
    await stoppedServe();
    const driver = await nextServe();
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

  // The loss is recorded after the next serve opened, so only the lease its start expired says the
  // run of the cut-off attempt is dead.
  it('resumes it when the clock moved between the start of the next serve and its first tick', async () => {
    await stoppedServe();
    let now = t0;
    const driver = await open({ clock: () => now });
    now = new Date(t0.getTime() + 1000);
    await driver.tick();
    await driver.drive();
    const attempts = startedEvents();
    assert.deepStrictEqual(
      attempts.map(({ attempt, session }) => [attempt, session?.resumes]),
      [
        [1, undefined],
        [2, first],
      ],
    );
  });

  // The agent is the setup's of the serve that starts the attempt, not the one the cut-off attempt
  // ran under: the Brewery may name another agent in foedrum.jsonc when it starts again.
  it("records the agent of the next serve's setup on the resumed attempt, not that of the cut-off one", async () => {
    await stoppedServe({ agent: 'claude_sub' });
    await nextServe({ agent: 'claude_api' });
    const attempts = startedEvents();
    assert.deepStrictEqual(
      attempts.map(({ attempt, session }) => [attempt, session?.agent]),
      [
        [1, 'claude_sub'],
        [2, 'claude_api'],
      ],
    );
    assert.equal(attempts[1]?.session?.resumes, first);
  });

  it('resumes it again after a second restart, still though the step has no attempt left', async () => {
    await stoppedServe();
    const afterFirst = await nextServe();
    afterFirst.close();
    await nextServe();
    const attempts = startedEvents();
    assert.deepStrictEqual(
      attempts.map(({ attempt }) => attempt),
      [1, 2, 3],
    );
    assert.equal(attempts[2]?.session?.resumes, first);
  });

  /**
   * A restart whose start expires plan#1's lease and whose first tick loses it and schedules
   * plan#2, while a pause holds plan#2 back; the restart stops, and the pause ends.
   */
  const restartHeldByPause = async (): Promise<void> => {
    const pause = { kind: 'pause', order: { issue: 1 }, ...human } as const;
    assert.equal(intake.issue(pause, t0).kind, 'accepted');
    const waiting = await open();
    await waiting.tick();
    waiting.close();
    assert.deepStrictEqual(
      startedEvents().map(({ attempt }) => attempt),
      [1],
    );
    assert.equal(
      intake.issue({ kind: 'continue', order: { issue: 1 }, ...human }, t0).kind,
      'accepted',
    );
  };

  it('resumes the retry that waited through a restart, which lost the attempt before it and started nothing (#1754)', async () => {
    await stoppedServe();
    await restartHeldByPause();
    // The next restart finds no lease of plan#1 to expire, though its owner is the same.
    const driver = await nextServe();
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

  it('schedules the next attempt as a retry, with no command of a person', async () => {
    await stoppedServe();
    await nextServe();
    const scheduled = store
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'step.scheduled' ? [event] : []));
    assert.deepStrictEqual(
      scheduled.map(({ attempt, retry }) => [attempt, retry]),
      [
        [1, undefined],
        [2, true],
      ],
    );
  });

  it('starts the attempt fresh when it runs no brewer, as a check step does', async () => {
    const check = { brews: () => false };
    await stoppedServe(check);
    await nextServe(check);
    const attempts = startedEvents();
    assert.deepStrictEqual(
      attempts.map(({ attempt }) => attempt),
      [1, 2],
    );
    assert.equal(attempts[1]?.session, undefined);
  });

  it('starts the attempt fresh when no session or worktree was recorded for it', async () => {
    await stoppedServe({ worktrees: [] });
    await nextServe({ worktrees: [] });
    const attempts = startedEvents();
    assert.deepStrictEqual(
      attempts.map(({ attempt }) => attempt),
      [1, 2],
    );
    assert.equal(attempts[0]?.session, undefined);
    assert.equal(attempts[1]?.session, undefined);
  });
});
