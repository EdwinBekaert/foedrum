// What the next serve does when the session it resumes was never set up (#1372, ADR 0529): the stop
// came before claude's init (while the repository's setup ran), so claude cannot resume the session.
// That failure spends no attempt, as the loss before it spent none, and the attempt after it starts
// fresh. Drivers on one in-memory store, with the fake brewer runner: no process starts (ADR 0021).

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type AttemptFacts, UNRESUMED_REASON } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { type Behaviour, behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';

const t0 = new Date('2026-10-15T12:00:00.000Z');
const first = '0f8fad5b-d9cb-469f-a165-708677289500';
const second = '0f8fad5b-d9cb-469f-a165-708677289501';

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

describe('the resume of a session its driver stopped before claude set it up (#1372)', () => {
  let store: EventStore;
  let intake: CommandLog;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  /** A serve that started plan#1 and stopped, then the next one, which plays `script` for plan. */
  const restarted = async (maxAttempts: number, script: Behaviour[]) => {
    const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan'], maxAttempts }) });
    intake = createCommandLog({ store, recipes });
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, t0);
    intake.issue(
      { kind: 'route', batchId: 'b1', recipe: 'pint', reason: 'label', source: 'label' },
      t0,
    );
    const open = async (plan: Behaviour[], sessionId: string): Promise<Driver> => {
      const driver = await openDriver({
        store,
        runner: fakeBrewerRunner({ plan }),
        recipes,
        clock: () => t0,
        lock: () => fakeLock('cellar'),
        takes: () => true,
        stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
        limits: () => defaultLimits,
        worktrees: [{ repo: 'acme/app', base: 'origin/main', manager: fakeWorktrees() }],
        sessionId: () => sessionId,
        resumes: () => false,
      });
      drivers.push(driver);
      return driver;
    };
    const stopped = await open(
      [behave.hang({ lastProgressAt: t0, turnsWithoutProgress: 0 })],
      first,
    );
    await stopped.drive();
    stopped.close();
    const driver = await open(script, second);
    await driver.tick();
    await driver.drive();
    return driver;
  };

  const startedEvents = () =>
    store.eventsAfter(0).flatMap(({ event }) => (event.type === 'step.started' ? [event] : []));

  it('spends no attempt, and the attempt after it starts fresh', async () => {
    const driver = await restarted(1, [unresumed(), behave.succeed()]);
    const attempts = startedEvents();
    assert.deepStrictEqual(
      attempts.map(({ attempt }) => attempt),
      [1, 2, 3],
    );
    assert.equal(attempts[1]?.session?.resumes, first, 'plan#2 asked to resume the session');
    assert.equal(attempts[2]?.session?.resumes, undefined, 'plan#3 starts fresh');
    assert.deepStrictEqual(attempts[2]?.session?.id, second);
    assert.notEqual(driver.state().batches.get('b1')?.lane.kind, 'stuck');
    const failure = store
      .eventsAfter(0)
      .flatMap(({ event }) =>
        event.type === 'step.finished' && event.attempt === 2 ? [event] : [],
      );
    assert.match(
      failure[0]?.outcome.kind === 'failed' ? failure[0].outcome.reason : '',
      new RegExp(`^${UNRESUMED_REASON}no conversation found`),
    );
  });

  it('still spends an attempt for another failure of the retry (regression test)', async () => {
    const driver = await restarted(1, [behave.fail(true)]);
    const lane = driver.state().batches.get('b1')?.lane;
    assert.equal(lane?.kind === 'stuck' && lane.reason.kind, 'attempts_exhausted');
    assert.equal(startedEvents().length, 2);
  });

  it('spends an attempt for the failed resume of a session no stop cut off (regression test)', async () => {
    // plan#1 failed on its own, so plan#2's resume is no consequence of a stopped driver.
    const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan'], maxAttempts: 2 }) });
    intake = createCommandLog({ store, recipes });
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, t0);
    intake.issue(
      { kind: 'route', batchId: 'b1', recipe: 'pint', reason: 'label', source: 'label' },
      t0,
    );
    const driver = await openDriver({
      store,
      runner: fakeBrewerRunner({ plan: [behave.fail(true), unresumed()] }),
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager: fakeWorktrees() }],
      sessionId: () => first,
      resumes: () => true,
    });
    drivers.push(driver);
    await driver.drive();
    const lane = driver.state().batches.get('b1')?.lane;
    assert.equal(lane?.kind === 'stuck' && lane.reason.kind, 'attempts_exhausted');
    assert.equal(startedEvents().length, 2);
  });
});
