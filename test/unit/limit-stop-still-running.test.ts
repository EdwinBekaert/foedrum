// The retry of an attempt a limit stopped resumes its session only once the run has stopped, also in
// the process that started it (#1214, ADR 0457): a run that has not ended still goes on in its
// worktree, so that retry starts fresh and says why.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';

const minute = 60_000;
const t0 = new Date('2026-10-15T12:00:00.000Z');
const first = '0f8fad5b-d9cb-469f-a165-708677289500';
const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan'], maxAttempts: 3, stall: { minutes: 20 } }),
});

describe('the retry of a limit-stopped attempt whose run has not ended (ADR 0457)', () => {
  let store: EventStore;
  let intake: CommandLog;
  let now: Date;
  let driver: Driver;

  beforeEach(async () => {
    store = openSqliteEventStore(':memory:');
    now = t0;
    intake = createCommandLog({ store, recipes });
    // A runner whose attempts ignore their stop and never end.
    const runner: BrewerRunner = {
      start: () => ({ ended: new Promise<AttemptEnd>(() => {}), stop: () => {} }),
      progress: (ref) =>
        ref.attempt === 1 ? { lastProgressAt: t0, turnsWithoutProgress: 0 } : undefined,
    };
    driver = await openDriver({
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
  });
  afterEach(() => {
    driver.close();
    store.close();
  });

  it('starts fresh, with its reason, while the stopped run goes on in this process', async () => {
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now);
    intake.issue(
      { kind: 'route', batchId: 'b1', recipe: 'pint', reason: 'label', source: 'label' },
      now,
    );
    await driver.drive();
    now = new Date(t0.getTime() + 60 * minute);
    await driver.tick();
    const lane = driver.state().batches.get('b1')?.lane;
    assert.equal(lane?.kind === 'stuck' && lane.reason.kind, 'deadline_passed');

    // Long after, the lease of the attempt that goes on has run out, which no longer holds a start.
    now = new Date(t0.getTime() + 24 * 60 * minute);
    intake.issue({ kind: 'retry', batchId: 'b1', by: 'octocat', via: 'terminal' }, now);
    await driver.drive();
    const started = store
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'step.started' ? [event] : []))
      .at(-1);
    assert.equal(started?.attempt, 2);
    assert.equal(started.session?.resumes, undefined);
    assert.equal(started.session?.fallback, 'plan#1 has not stopped running yet');
  });
});
