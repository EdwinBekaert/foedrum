// What another driver does with the attempt of a driver that stalled (#1372, ADR 0529): its lease ran
// out, so the attempt is lost and scheduled again without spending an attempt, but the stalled
// driver's run may go on in its worktree, so the retry starts fresh instead of resuming there. Two
// drivers on one in-memory store, with the fake brewer runner: no process starts (ADR 0021).

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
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
});
