// What the retry of an attempt a limit stopped does: a deadline or a hung process
// stops the attempt and sticks the batch, and the person's retry continues its session instead of
// starting fresh, whatever the brewer's retryMode.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import type { AttemptEnd, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { afterLimitStop } from '../../src/engine/session-resume.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';

const minute = 60_000;
const t0 = new Date('2026-10-15T12:00:00.000Z');
const at = (minutes: number): Date => new Date(t0.getTime() + minutes * minute);
const plan = (attempt: number) => ({ batchId: 'b1', stepId: 'plan', attempt });
const first = '0f8fad5b-d9cb-469f-a165-708677289500';
const folder = (attempt: number) =>
  join('work', 'acme.app', 'attempts', 'b1', 'plan', String(attempt));

// The brewer's own retryMode is fresh (`resumes: () => false` below): only a limit stop resumes.
const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan', 'implement'], maxAttempts: 3, stall: { minutes: 20 } }),
});

describe('the retry of an attempt a limit stopped (ADR 0457)', () => {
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
  const hungRunner = () => {
    const started: string[] = [];
    const running = new Map<string, (end: AttemptEnd) => void>();
    const runner: BrewerRunner = {
      start: ({ ref }) => {
        const key = attemptKey.encode(ref);
        started.push(key);
        const ended = new Promise<AttemptEnd>((resolve) => running.set(key, resolve));
        return {
          ended,
          // Stopped by the engine: it ends cancelled, which Stuck refuses to record.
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
    return { runner, started };
  };

  const run = async () => {
    intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now);
    intake.issue(
      { kind: 'route', batchId: 'b1', recipe: 'pint', reason: 'label', source: 'label' },
      now,
    );
    const { runner, started } = hungRunner();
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
    await driver.drive();
    return { driver, started };
  };

  const retried = async (driver: Driver) => {
    const retry = { kind: 'retry', batchId: 'b1', by: 'octocat', via: 'terminal' } as const;
    assert.equal(intake.issue(retry, now).kind, 'accepted');
    await driver.drive();
    return store
      .eventsAfter(0)
      .flatMap(({ event }) => (event.type === 'step.started' ? [event] : []))
      .at(-1);
  };

  for (const [why, stopAt, reason] of [
    ['its deadline', 60, 'deadline_passed'],
    ['a hung process', 20, 'stalled'],
  ] as const) {
    it(`resumes the session of an attempt stopped at ${why}, in the worktree it made`, async () => {
      const { driver, started } = await run();
      now = at(stopAt);
      await driver.tick();
      const lane = driver.state().batches.get('b1')?.lane;
      assert.equal(lane?.kind === 'stuck' && lane.reason.kind, reason);
      const resumed = await retried(driver);
      assert.equal(resumed?.attempt, 2);
      assert.deepStrictEqual(resumed.session, {
        id: first,
        agent: 'claude_sub',
        resumes: first,
        worktree: folder(1),
      });
      assert.deepStrictEqual(started, [attemptKey.encode(plan(1)), attemptKey.encode(plan(2))]);
    });
  }
});

describe('afterLimitStop', () => {
  const deadlineAt = '2026-10-22T13:00:00.000Z';
  const worktree = {
    repo: 'acme/app',
    path: 'work/b1/plan/1',
    branch: 'foedrum/b1/plan/1',
    commit: 'c'.repeat(40),
  };
  const ordered = eventBuilders['batch.ordered']({
    batchId: 'b1',
    order: { issue: 1 },
    routeBy: deadlineAt,
  });
  const started = (stepId: string): Event[] => [
    eventBuilders['step.scheduled']({ batchId: 'b1', stepId, attempt: 1, deadlineAt }),
    eventBuilders['step.started']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: 'b1',
      stepId,
      attempt: 1,
      session: { id: first, agent: 'claude_sub', worktree: worktree.path },
      worktree,
    }),
  ];
  // The second attempt of plan, scheduled as a retry.
  const retry = eventBuilders['step.scheduled']({
    batchId: 'b1',
    stepId: 'plan',
    attempt: 2,
    deadlineAt,
    retry: true,
  });
  const after = (events: Event[], stepId = 'plan') => {
    const batch = fold([ordered, ...events]).batches.get('b1');
    assert.ok(batch !== undefined);
    return afterLimitStop(batch, { batchId: 'b1', stepId, attempt: 2 });
  };
  const late = { kind: 'deadline_passed', stepId: 'plan', deadlineAt } as const;

  it('is true for the retry of an attempt stopped at its deadline or for a hung process', () => {
    const hung = {
      kind: 'stalled',
      stepId: 'plan',
      lastProgressAt: deadlineAt,
      turnsWithoutProgress: 0,
    } as const;
    for (const reason of [late, hung]) {
      const stuck = eventBuilders['batch.stuck']({
        at: '2026-10-15T12:30:00.000Z',
        batchId: 'b1',
        reason,
        options: ['retry'],
        remindAt: deadlineAt,
      });
      assert.equal(after([...started('plan'), stuck, retry]), true, reason.kind);
    }
  });

  it('is false for an attempt that is no retry, though a limit stopped the one before it', () => {
    const stuck = eventBuilders['batch.stuck']({
      at: '2026-10-15T12:30:00.000Z',
      batchId: 'b1',
      reason: late,
      options: ['retry'],
      remindAt: deadlineAt,
    });
    const fresh = eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId: 'plan',
      attempt: 2,
      deadlineAt,
    });
    assert.equal(after([...started('plan'), stuck, fresh]), false);
  });

  it('is false for a retry of an attempt another Stuck abandoned: its process may still run', () => {
    const stopped = eventBuilders['batch.stuck']({
      at: '2026-10-15T12:30:00.000Z',
      batchId: 'b1',
      reason: { kind: 'stopped', stepId: 'plan', by: 'ada', via: 'terminal' },
      options: ['retry'],
      remindAt: deadlineAt,
    });
    assert.equal(after([...started('plan'), stopped, retry]), false);
  });

  it('is true for the retry of a started attempt the Stuck abandoned beside the step it names, as a sibling in a group is (#1754)', () => {
    const other = eventBuilders['batch.stuck']({
      at: '2026-10-15T12:30:00.000Z',
      batchId: 'b1',
      reason: { ...late, stepId: 'implement' },
      options: ['retry'],
      remindAt: deadlineAt,
    });
    assert.equal(after([...started('plan'), ...started('implement'), other, retry]), true);
  });

  it('is false for a retry of an attempt that had not started when another step’s limit stopped the batch: regression test', () => {
    const other = eventBuilders['batch.stuck']({
      at: '2026-10-15T12:30:00.000Z',
      batchId: 'b1',
      reason: { ...late, stepId: 'implement' },
      options: ['retry'],
      remindAt: deadlineAt,
    });
    const waiting = eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId: 'plan',
      attempt: 1,
      deadlineAt,
    });
    assert.equal(after([waiting, ...started('implement'), other, retry]), false);
  });

  it('is false for the first attempt, which has none before it', () => {
    const batch = fold([ordered, ...started('plan')]).batches.get('b1');
    assert.ok(batch !== undefined);
    assert.equal(afterLimitStop(batch, { batchId: 'b1', stepId: 'plan', attempt: 1 }), false);
  });
});
