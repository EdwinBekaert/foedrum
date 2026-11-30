// The retry of an attempt a limit stopped resumes its session only in the process that ran the
// attempt (#1214, ADR 0457): the run of another driver or of an earlier process may still go on in
// its worktree, so that retry starts fresh and says why.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { behave, fakeBrewerRunner } from '../helpers/fake-brewer-runner.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';

const minute = 60_000;
const t0 = new Date('2026-10-15T12:00:00.000Z');
const first = '0f8fad5b-d9cb-469f-a165-708677289500';
const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan'], maxAttempts: 3, stall: { minutes: 20 } }),
});

describe('the retry of an attempt another process ran and a limit stopped (ADR 0457)', () => {
  let store: EventStore;
  let intake: CommandLog;
  let now: Date;
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    now = t0;
    intake = createCommandLog({ store, recipes });
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const open = async (runner: ReturnType<typeof fakeBrewerRunner>): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager: fakeWorktrees() }],
      sessionId: () => first,
      resumes: () => false,
    });
    drivers.push(driver);
    return driver;
  };

  it('starts fresh, with its reason, when the process that stopped the attempt is gone', async () => {
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now);
    intake.issue(
      { kind: 'route', batchId: 'b1', recipe: 'pint', reason: 'label', source: 'label' },
      now,
    );
    const hung = fakeBrewerRunner({
      plan: [behave.hang({ lastProgressAt: t0, turnsWithoutProgress: 0 })],
    });
    const earlier = await open(hung);
    await earlier.drive();
    now = new Date(t0.getTime() + 60 * minute);
    await earlier.tick();
    earlier.close();
    const stuck = earlier.state().batches.get('b1')?.lane;
    assert.equal(stuck?.kind === 'stuck' && stuck.reason.kind, 'deadline_passed');

    const later = await open(fakeBrewerRunner({ plan: [behave.succeed()] }));
    intake.issue({ kind: 'retry', batchId: 'b1', by: 'octocat', via: 'terminal' }, now);
    await later.drive();
    const started = store
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'step.started' ? [event] : []))
      .at(-1);
    assert.equal(started?.attempt, 2);
    assert.equal(started.session?.resumes, undefined);
    assert.equal(started.session?.fallback, 'plan#1 ran under another process');
  });
});
