// The driver starts no attempt of a batch whose fix round's pull request ended: the attempt ends
// cancelled, spends no retry, and the batch goes on to its openPullRequest action. A brewer attempt
// that runs when the end is recorded still runs to its end.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type AttemptRef, attemptKey } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, type DriverActions, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  checksFinished,
  firstHead,
  fixPullRequest,
  orderedWith,
  pushed,
  scheduled,
  step,
} from '../helpers/open-pull-request.ts';

const t0 = new Date('2026-10-15T12:00:00.000Z');
const recipes = fakeRecipes({
  ale: fakeRecipe({
    steps: ['plan', 'open'],
    actions: { open: 'openPullRequest' },
    routes: { open: { pull_request: 'plan' } },
    pullRequests: [],
  }),
});
const plan = (attempt: number): AttemptRef => ({ batchId: 'b1', stepId: 'plan', attempt });

/** A runner whose attempts run until the test ends them; it records what it started and stopped. */
const handRunner = () => {
  const running = new Map<string, (end: AttemptEnd) => void>();
  const started: AttemptRef[] = [];
  const stopped: string[] = [];
  const runner: BrewerRunner = {
    start: ({ ref }: AttemptStart) => {
      started.push(ref);
      const key = attemptKey.encode(ref);
      const ended = new Promise<AttemptEnd>((resolve) => running.set(key, resolve));
      return {
        ended,
        stop: () => {
          stopped.push(key);
          running.get(key)?.({ ending: { kind: 'cancelled' } });
          running.delete(key);
        },
      };
    },
    progress: (ref) =>
      running.has(attemptKey.encode(ref))
        ? { lastProgressAt: t0, turnsWithoutProgress: 0 }
        : undefined,
  };
  return { runner, started, stopped };
};

/** An action that applies nothing of its own and ends with the pull request it opened. */
const actions: DriverActions = {
  due: () => [],
  target: { find: async () => undefined, apply: async () => null },
  ending: () => ({ kind: 'succeeded', output: { pullRequest: fixPullRequest } }),
};

/**
 * Batch b1 of the ale recipe: plan, the action that opened its pull request, then a fix round sent
 * back from it. Plan #2 of the round failed, and plan #3 is scheduled, not started.
 */
const round: Event[] = [
  ...orderedWith('b1', 'ale'),
  scheduled('b1', 'plan', 1),
  ...step('b1', 'plan', 1),
  scheduled('b1', 'open', 1),
  pushed('b1', firstHead),
  eventBuilders['effect.applied']({
    key: JSON.stringify(['b1', 'pull_request']),
    result: fixPullRequest,
  }),
  ...step('b1', 'open', 1, { pullRequest: fixPullRequest }),
  eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests: [fixPullRequest] }),
  checksFinished('b1', firstHead),
  scheduled('b1', 'plan', 2, {
    from: 'open',
    why: 'pull_request',
    pullRequest: fixPullRequest,
    head: firstHead,
  }),
  eventBuilders['step.started']({ batchId: 'b1', stepId: 'plan', attempt: 2 }),
  eventBuilders['step.finished']({
    batchId: 'b1',
    stepId: 'plan',
    attempt: 2,
    outcome: { kind: 'failed', retryable: true, reason: 'tests fail' },
  }),
  eventBuilders['step.scheduled']({
    batchId: 'b1',
    stepId: 'plan',
    attempt: 3,
    deadlineAt: '2026-10-15T14:00:00.000Z',
    retry: true,
  }),
];
const merged = eventBuilders['pull_request.ended']({
  batchId: 'b1',
  pullRequest: fixPullRequest,
  state: 'merged',
});

describe('openDriver: the end of the fix round’s pull request', () => {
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

  const seed = (events: Event[]): void => {
    for (const event of events) store.withTransaction((tx) => tx.append(event));
  };
  const open = async (runner: BrewerRunner): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => t0,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      actions,
    });
    drivers.push(driver);
    return driver;
  };

  it('an attempt scheduled before the pull request ended is cancelled at its start and counts no attempt', async () => {
    seed([...round, merged]);
    const hand = handRunner();
    const driver = await open(hand.runner);
    await driver.drive();
    assert.deepStrictEqual(hand.started, []);
    const batch = driver.state().batches.get('b1');
    const lost = batch?.steps.get('plan')?.attempts.get(3);
    assert.equal(lost?.phase, 'finished');
    assert.equal(lost?.phase === 'finished' && lost.outcome.kind, 'cancelled');
    // Plan #2 failed and plan #3 never ran: with #3 counted, plan's two attempts are spent and the
    // batch is Stuck; uncounted, the batch goes on to the action.
    assert.notEqual(batch?.lane.kind, 'stuck');
    assert.equal(batch?.steps.get('open')?.attempts.has(2), true);
    assert.equal(batch?.steps.get('plan')?.attempts.has(4), false);
  });

  it('a brewer attempt that runs when the pull request ends is not stopped: regression test', async () => {
    seed(round);
    const hand = handRunner();
    const driver = await open(hand.runner);
    await driver.drive();
    assert.deepStrictEqual(hand.started, [plan(3)]);
    const decision = intake.issue({ kind: 'record', event: merged }, t0);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    await driver.tick();
    assert.deepStrictEqual(hand.stopped, []);
    assert.equal(
      driver.state().batches.get('b1')?.steps.get('plan')?.attempts.get(3)?.phase,
      'started',
    );
  });
});
