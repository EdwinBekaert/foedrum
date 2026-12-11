// What a retry does with the children of a parallel group when a limit stopped one of them (#1754,
// ADR 0457): the Stuck stops its sibling's run too, so the retry resumes the session of each, not
// only that of the child the limit named. A driver on one in-memory store, with a runner whose
// attempts hang.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { attemptKey } from '../../src/engine/attempt-key.ts';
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
const at = (minutes: number): Date => new Date(t0.getTime() + minutes * minute);
const children = ['correctness', 'security'];
const sessions = [
  '0f8fad5b-d9cb-469f-a165-708677289500',
  '0f8fad5b-d9cb-469f-a165-708677289501',
  '0f8fad5b-d9cb-469f-a165-708677289502',
  '0f8fad5b-d9cb-469f-a165-708677289503',
];
const folder = (stepId: string, attempt: number) =>
  join('work', 'acme.app', 'attempts', 'b1', stepId, String(attempt));

// The brewer's own retryMode is fresh (`resumes: () => false` below): only a limit stop resumes.
const recipes = fakeRecipes({
  flight: fakeRecipe({
    steps: ['tasting'],
    groups: { tasting: children },
    maxAttempts: 3,
    stall: { minutes: 20 },
  }),
});

describe('the retry of a parallel group a limit stopped (#1754)', () => {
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

  /** A runner whose attempts run until stopped; its last line came at the start, so it goes stale. */
  const hungRunner = (): BrewerRunner => {
    const running = new Map<string, (end: AttemptEnd) => void>();
    return {
      start: ({ ref }) => {
        const key = attemptKey.encode(ref);
        const ended = new Promise<AttemptEnd>((resolve) => running.set(key, resolve));
        return {
          ended,
          stop: () => {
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
  };

  /** The `step.started` events of the batch, in the order recorded. */
  const startedEvents = () =>
    store.eventsAfter(0).flatMap(({ event }) => (event.type === 'step.started' ? [event] : []));

  /** Both children running, a limit passed at `stopAt` minutes, the batch Stuck on it, then a retry. */
  const retriedAfter = async (stopAt: number, reason: string) => {
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now);
    intake.issue(
      { kind: 'route', batchId: 'b1', recipe: 'flight', reason: 'label', source: 'label' },
      now,
    );
    let next = 0;
    const driver = await openDriver({
      store,
      runner: hungRunner(),
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager: fakeWorktrees() }],
      sessionId: () => sessions[next++] ?? 'unexpected',
      resumes: () => false,
    });
    drivers.push(driver);
    await driver.drive();
    assert.deepStrictEqual(
      startedEvents().map(({ stepId }) => stepId),
      children,
    );
    now = at(stopAt);
    await driver.tick();
    const lane = driver.state().batches.get('b1')?.lane;
    assert.equal(lane?.kind === 'stuck' && lane.reason.kind, reason);
    const retry = { kind: 'retry', batchId: 'b1', by: 'octocat', via: 'terminal' } as const;
    assert.equal(intake.issue(retry, now).kind, 'accepted');
    await driver.drive();
    return startedEvents();
  };

  for (const [why, stopAt, reason] of [
    ['its deadline', 60, 'deadline_passed'],
    ['a hung process', 20, 'stalled'],
  ] as const) {
    it(`resumes the session of each child in its own worktree when one passed ${why}`, async () => {
      const started = await retriedAfter(stopAt, reason);
      assert.deepStrictEqual(started.map(({ stepId, attempt }) => `${stepId}#${attempt}`).sort(), [
        'correctness#1',
        'correctness#2',
        'security#1',
        'security#2',
      ]);
      for (const stepId of children) {
        const before = started.find((event) => event.stepId === stepId && event.attempt === 1);
        const after = started.find((event) => event.stepId === stepId && event.attempt === 2);
        assert.ok(before?.session !== undefined, `${stepId}#1 recorded no session`);
        assert.deepStrictEqual(
          after?.session,
          {
            id: after?.session?.id,
            agent: 'claude_sub',
            resumes: before.session.id,
            worktree: folder(stepId, 1),
          },
          `${stepId}#2 did not resume the session of ${stepId}#1`,
        );
      }
    });
  }
});
