// The driver: its lock and start come before any work, it holds the lease of every batch it drives
// and renews it, skips the batches another driver holds, stops at the next step boundary when it
// loses one, and applies a batch's effects only while it holds it. An in-memory store, a runner
// the test ends by hand, and a second command log for the intake and the other writers. Design:
// docs/design/engine/drivers.md.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type AttemptRef, attemptKey } from '../../src/engine/attempt-key.ts';
import {
  type BaseMerge,
  baseMergeKey,
  type PendingMerge,
  type WorktreeMerged,
} from '../../src/engine/base-merge.ts';
import { takeOver } from '../../src/engine/batch-leases.ts';
import type {
  AttemptEnd,
  AttemptLimits,
  AttemptStart,
  BrewerRunner,
} from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import {
  type Driver,
  type DriverActions,
  type DriverEffects,
  type DriverNotice,
  type DriverOptions,
  openDriver,
} from '../../src/engine/driver.ts';
import { DriverRunningError } from '../../src/engine/driver-lock.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EffectTarget } from '../../src/engine/effects.ts';
import type { EffectKey, EventStore, EventStoreTransaction } from '../../src/engine/event-store.ts';
import { fold, type State } from '../../src/engine/fold.ts';
import { openOrders } from '../../src/engine/limits.ts';
import { GATE_OUTPUT } from '../../src/engine/recipes.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { KeptFile } from '../../src/schemas/store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { guardRefusedOutcome } from '../helpers/commit-round-events.ts';
import { attemptReadEvent, eventBuilders } from '../helpers/events.ts';
import { unreachableOutcome } from '../helpers/failed-attempt.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { FAKE_COMMIT, type FakeWorktrees, fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { continueCommand, pauseCommand } from '../helpers/pause-commands.ts';
import { windDownCommand } from '../helpers/wind-down.ts';

const minute = 60_000;
const t0 = new Date('2026-10-15T12:00:00.000Z');
const at = (minutes: number): Date => new Date(t0.getTime() + minutes * minute);
const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan', 'implement'] }),
  half: fakeRecipe({ steps: ['plan'] }),
  // As half, with a step deadline of six hours.
  cask: fakeRecipe({ steps: ['plan'], deadlineMs: 6 * hour }),
  // One check step.
  checked: fakeRecipe({ steps: ['green'], checks: ['green'] }),
  // Its plan step is interactive: a person's session.
  lauter: fakeRecipe({ steps: ['plan', 'implement'], interactive: ['plan'] }),
  ale: fakeRecipe({
    steps: ['plan', 'open'],
    actions: { open: 'openPullRequest' },
    pullRequests: [],
  }),
  // A human gate before rack's archive.
  rack: fakeRecipe({
    steps: ['approval', 'archive'],
    actions: { approval: 'gate', archive: 'archive' },
    pullRequests: [],
  }),
  // Its green check merges the base first.
  nip: fakeRecipe({
    steps: ['implement', 'green', 'open'],
    actions: { open: 'openPullRequest' },
    merges: ['green'],
    pullRequests: [],
  }),
  // Test-first: a Cellarman that finds an older test wrong goes back to the Gauger.
  brut: fakeRecipe({
    steps: ['gauge', 'red', 'implement', 'green'],
    checks: ['red', 'green'],
    proven: 'gauge',
    routes: {
      red: { failed: 'gauge' },
      implement: { findings: 'gauge' },
      green: { failed: 'implement' },
    },
    maxRounds: 1,
  }),
});
const succeeded: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [] },
};

/**
 * A runner whose attempts run until the test ends them; a stopped one ends cancelled, with
 * `stopped`'s report.
 */
const handRunner = (onStop: Partial<AttemptEnd> = {}) => {
  const running = new Map<string, (end: AttemptEnd) => void>();
  const failing = new Map<string, (error: Error) => void>();
  // The attempts whose end rejected: a broken runner may report them on, also after their stop.
  const broken = new Set<string>();
  const started: AttemptRef[] = [];
  const stopped: string[] = [];
  const runner: BrewerRunner = {
    start: ({ ref }: AttemptStart) => {
      started.push(ref);
      const key = attemptKey.encode(ref);
      const ended = new Promise<AttemptEnd>((resolve, reject) => {
        running.set(key, resolve);
        failing.set(key, reject);
      });
      return {
        ended,
        stop: () => {
          stopped.push(key);
          running.get(key)?.({ ...onStop, ending: { kind: 'cancelled' } });
          running.delete(key);
        },
      };
    },
    progress: (ref) =>
      running.has(attemptKey.encode(ref)) || broken.has(attemptKey.encode(ref))
        ? { lastProgressAt: t0, turnsWithoutProgress: 0 }
        : undefined,
  };
  /** Ends the running attempt `ref` with `ending`. */
  const end = (
    ref: AttemptRef,
    ending: Ending = succeeded,
    more: Partial<AttemptEnd> = {},
  ): void => {
    const key = attemptKey.encode(ref);
    const resolve = running.get(key);
    assert.ok(resolve, `${key} runs`);
    running.delete(key);
    resolve({ ...more, ending });
  };
  /**
   * Rejects the end of the running attempt `ref` with `error`: the runner itself broke. It still
   * reports the attempt's progress, also after its stop, as a broken runner may.
   */
  const reject = (ref: AttemptRef, error: Error): void => {
    const key = attemptKey.encode(ref);
    const fail = failing.get(key);
    assert.ok(fail && running.has(key), `${key} runs`);
    broken.add(key);
    fail(error);
  };
  return { runner, started, stopped, end, reject };
};

/** A code host that applies every effect it is asked to, counting each. */
const fakeHost = () => {
  const applied: string[] = [];
  const target: EffectTarget = {
    find: async (key) => (applied.includes(key) ? { result: { key } } : undefined),
    apply: async (key) => {
      applied.push(key);
      return { key };
    },
  };
  return { applied, target };
};

/** One comment per succeeded attempt of the batch, as the chaos harness has. */
const commentsDue = (state: State, batchId: string): EffectKey[] =>
  [...(state.batches.get(batchId)?.steps.values() ?? [])].flatMap((step) =>
    [...step.attempts.values()].flatMap((attempt) =>
      attempt.phase === 'finished' && attempt.outcome.kind === 'succeeded'
        ? [{ batchId, stepId: step.id, attempt: attempt.attempt, effect: 'comment' }]
        : [],
    ),
  );

const plan = (batchId: string, attempt = 1): AttemptRef => ({ batchId, stepId: 'plan', attempt });
const types = (store: EventStore, batchId: string): string[] =>
  store
    .eventsAfter(0)
    .map(({ event }) => event)
    .filter((event) => 'batchId' in event && event.batchId === batchId)
    .map((event: Event) =>
      'attempt' in event ? `${event.type} ${event.stepId}#${event.attempt}` : event.type,
    );

describe('openDriver', () => {
  let store: EventStore;
  let now: Date;
  let intake: CommandLog;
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

  /** Orders `batchId` and routes it to `recipe`, pint by default: its first step is scheduled. */
  const order = (batchId: string, recipe = 'pint'): void => {
    const issue = Number(batchId.slice(1));
    assert.equal(intake.issue({ kind: 'order', batchId, order: { issue } }, now).kind, 'accepted');
    const route = { kind: 'route', batchId, recipe, reason: 'label', source: 'label' } as const;
    assert.equal(intake.issue(route, now).kind, 'accepted');
  };

  const open = async (options: Partial<DriverOptions> & { owner?: string } = {}) => {
    const { owner = 'cellar', ...rest } = options;
    const driver = await openDriver({
      store,
      runner: handRunner().runner,
      recipes,
      clock: () => now,
      lock: () => fakeLock(owner),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      ...rest,
    });
    drivers.push(driver);
    return driver;
  };
  const batchLease = (batchId: string) =>
    store.batchLeases(now).find((lease) => lease.batchId === batchId);
  /** Another driver's lease of `batchId`, until `until` minutes from t0. */
  const holdFor = (owner: string, batchId: string, until = 5) =>
    store.withTransaction((tx) => tx.putBatchLease({ batchId, owner, expiresAt: at(until) }));

  describe('a cap on check steps (ADR 0526)', () => {
    const green = (batchId: string): AttemptRef => ({ batchId, stepId: 'green', attempt: 1 });
    const checks = (...batchIds: string[]): void => {
      for (const batchId of batchIds) order(batchId, 'checked');
    };

    it('starts two of three due checks under a cap of two, and the third once one ends', async () => {
      const brewer = handRunner();
      checks('b1', 'b2', 'b3');
      const driver = await open({ runner: brewer.runner, checkConcurrency: 2 });
      await driver.drive();
      assert.deepStrictEqual(brewer.started, [green('b1'), green('b2')]);
      brewer.end(green('b1'));
      await driver.tick();
      assert.deepStrictEqual(brewer.started, [green('b1'), green('b2'), green('b3')]);
    });

    it('never starts a check while the cap stays full, over several passes', async () => {
      const brewer = handRunner();
      checks('b1', 'b2');
      const driver = await open({ runner: brewer.runner, checkConcurrency: 1 });
      await driver.drive();
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(brewer.started, [green('b1')]);
      assert.equal(
        driver.state().batches.get('b2')?.steps.get('green')?.attempts.get(1)?.phase,
        'scheduled',
      );
    });

    it('starts a brewer step while the check slots are full', async () => {
      const brewer = handRunner();
      checks('b1', 'b2');
      order('b3', 'half');
      const driver = await open({ runner: brewer.runner, checkConcurrency: 1 });
      await driver.drive();
      assert.deepStrictEqual(brewer.started, [green('b1'), plan('b3')]);
    });

    describe("a brewer's own test run takes a slot (ADR 1788)", () => {
      it('starts no check while a test run holds the one slot of a cap of one, over several passes', async () => {
        const brewer = handRunner();
        checks('b1');
        const driver = await open({
          runner: brewer.runner,
          checkConcurrency: 1,
          testRuns: () => 1,
        });
        await driver.drive();
        await driver.tick();
        assert.deepStrictEqual(brewer.started, []);
        assert.equal(
          driver.state().batches.get('b1')?.steps.get('green')?.attempts.get(1)?.phase,
          'scheduled',
        );
      });

      it('starts the check once the test run released its slot, reading the count anew at each pass', async () => {
        const brewer = handRunner();
        checks('b1');
        let runs = 1;
        const driver = await open({
          runner: brewer.runner,
          checkConcurrency: 1,
          testRuns: () => runs,
        });
        await driver.drive();
        assert.deepStrictEqual(brewer.started, []);
        runs = 0;
        await driver.tick();
        assert.deepStrictEqual(brewer.started, [green('b1')]);
      });

      it('starts only as many checks as the slots a test run leaves free in a larger cap', async () => {
        const brewer = handRunner();
        checks('b1', 'b2');
        const driver = await open({
          runner: brewer.runner,
          checkConcurrency: 2,
          testRuns: () => 1,
        });
        await driver.drive();
        assert.deepStrictEqual(brewer.started, [green('b1')]);
      });

      it('starts a brewer step while a test run holds the only slot, and holds the check', async () => {
        const brewer = handRunner();
        checks('b1');
        order('b3', 'half');
        const driver = await open({
          runner: brewer.runner,
          checkConcurrency: 1,
          testRuns: () => 1,
        });
        await driver.drive();
        assert.deepStrictEqual(brewer.started, [plan('b3')]);
      });

      it('starts a check at once under a cap of one when no test run holds a slot: regression test', async () => {
        const brewer = handRunner();
        checks('b1');
        const driver = await open({
          runner: brewer.runner,
          checkConcurrency: 1,
          testRuns: () => 0,
        });
        await driver.drive();
        assert.deepStrictEqual(brewer.started, [green('b1')]);
      });

      it('starts every check when the Brewery sets no cap, whatever test runs hold: regression test', async () => {
        const brewer = handRunner();
        checks('b1', 'b2');
        const driver = await open({ runner: brewer.runner, testRuns: () => 3 });
        await driver.drive();
        assert.deepStrictEqual(brewer.started, [green('b1'), green('b2')]);
      });
    });

    it('expires no check while it waits, and counts its deadline from its start', async () => {
      const brewer = handRunner();
      checks('b1', 'b2');
      const driver = await open({ runner: brewer.runner, checkConcurrency: 1 });
      await driver.drive();
      // Past b2's deadline as scheduled, and b1's, which the supervisor expires: b2 gets the slot.
      now = at(90);
      await driver.tick();
      const attempt = driver.state().batches.get('b2')?.steps.get('green')?.attempts.get(1);
      assert.equal(attempt?.phase, 'started');
      assert.equal(attempt?.deadlineAt, at(150).toISOString());
      assert.equal(driver.state().batches.get('b2')?.lane.kind, 'brewing');
    });

    it('frees no slot when a check that waits is cancelled', async () => {
      const brewer = handRunner();
      checks('b1', 'b2', 'b3');
      const driver = await open({ runner: brewer.runner, checkConcurrency: 1 });
      await driver.drive();
      intake.issue({ kind: 'cancel', batchId: 'b2', by: 'ada', via: 'terminal' }, now);
      await driver.tick();
      assert.equal(driver.state().batches.get('b2')?.lane.kind, 'cancelled');
      assert.deepStrictEqual(brewer.started, [green('b1')]);
      // The cancelled check holds no place: b3's starts when b1's ends.
      brewer.end(green('b1'));
      await driver.tick();
      assert.deepStrictEqual(brewer.started, [green('b1'), green('b3')]);
    });

    it('counts an attempt the wiring says takes a check slot, as a Brett step does', async () => {
      const brewer = handRunner();
      checks('b1');
      order('b2', 'half');
      const driver = await open({
        runner: brewer.runner,
        checkConcurrency: 1,
        takesCheckSlot: (ref) => ref.stepId === 'plan',
      });
      await driver.drive();
      assert.deepStrictEqual(brewer.started, [green('b1')]);
    });

    it('waits behind no check of a batch that no driver holds', async () => {
      const brewer = handRunner();
      // b1's check is due first, but no driver drives b1.
      checks('b1', 'b2');
      const driver = await open({
        runner: brewer.runner,
        checkConcurrency: 1,
        takes: (batchId) => batchId !== 'b1',
      });
      await driver.drive();
      assert.deepStrictEqual(brewer.started, [green('b2')]);
    });

    it('moves the deadline of a check once, so a start that keeps failing still runs out', async () => {
      const brewer = handRunner();
      checks('b1');
      // The worktree's commit is no sha, so the guard refuses every start.
      const manager = fakeWorktrees({ commit: 'not-a-sha' });
      const driver = await open({
        runner: brewer.runner,
        checkConcurrency: 1,
        worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
      });
      const moved = () =>
        types(store, 'b1').filter((type) => type.startsWith('step.rescheduled')).length;
      await driver.tick();
      // The driver's first take of the batch and the check's slot each moved it.
      const first = moved();
      for (const minutes of [5, 10]) {
        now = at(minutes);
        await driver.tick();
      }
      assert.equal(moved(), first);
      now = at(70);
      await driver.tick();
      // Its deadline ran out: the unstarted attempt is abandoned and the batch is Stuck.
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'stuck');
    });

    it('starts every due check at once when no cap is set: regression test', async () => {
      const brewer = handRunner();
      checks('b1', 'b2', 'b3');
      const driver = await open({ runner: brewer.runner });
      await driver.drive();
      assert.deepStrictEqual(brewer.started, [green('b1'), green('b2'), green('b3')]);
    });

    describe('a cap changed while the driver runs (#1758)', () => {
      it('starts a check that waited once the cap is raised, at the next drive', async () => {
        const brewer = handRunner();
        checks('b1', 'b2');
        const driver = await open({ runner: brewer.runner, checkConcurrency: 1 });
        await driver.drive();
        assert.deepStrictEqual(brewer.started, [green('b1')]);
        driver.setCheckConcurrency(2);
        await driver.drive();
        assert.deepStrictEqual(brewer.started, [green('b1'), green('b2')]);
      });

      it('stops no check that runs when the cap is lowered, and starts none until fewer run than the new cap', async () => {
        const brewer = handRunner();
        checks('b1', 'b2', 'b3');
        const driver = await open({ runner: brewer.runner, checkConcurrency: 2 });
        await driver.drive();
        assert.deepStrictEqual(brewer.started, [green('b1'), green('b2')]);
        driver.setCheckConcurrency(1);
        brewer.end(green('b1'));
        await driver.tick();
        // b2 still runs, and the cap is 1: b3 waits.
        assert.deepStrictEqual(brewer.started, [green('b1'), green('b2')]);
        assert.deepStrictEqual(brewer.stopped, []);
        brewer.end(green('b2'));
        await driver.tick();
        assert.deepStrictEqual(brewer.started, [green('b1'), green('b2'), green('b3')]);
        assert.deepStrictEqual(brewer.stopped, []);
      });

      it('stops no check that runs when the cap is lowered below the number that run', async () => {
        const brewer = handRunner();
        checks('b1', 'b2');
        const driver = await open({ runner: brewer.runner, checkConcurrency: 2 });
        await driver.drive();
        driver.setCheckConcurrency(1);
        await driver.drive();
        await driver.tick();
        assert.deepStrictEqual(brewer.stopped, []);
        assert.equal(driver.state().batches.get('b1')?.lane.kind, 'brewing');
        assert.equal(driver.state().batches.get('b2')?.lane.kind, 'brewing');
      });

      it('caps a driver that had none: checks that run go on, and a check ordered later waits for a place', async () => {
        const brewer = handRunner();
        checks('b1', 'b2');
        const driver = await open({ runner: brewer.runner });
        await driver.drive();
        assert.deepStrictEqual(brewer.started, [green('b1'), green('b2')]);
        driver.setCheckConcurrency(1);
        checks('b3');
        await driver.drive();
        assert.deepStrictEqual(brewer.started, [green('b1'), green('b2')]);
        brewer.end(green('b1'));
        brewer.end(green('b2'));
        await driver.tick();
        assert.deepStrictEqual(brewer.started, [green('b1'), green('b2'), green('b3')]);
      });

      it('lifts the cap of a driver that had one: every due check starts at the next drive', async () => {
        const brewer = handRunner();
        checks('b1', 'b2', 'b3');
        const driver = await open({ runner: brewer.runner, checkConcurrency: 1 });
        await driver.drive();
        assert.deepStrictEqual(brewer.started, [green('b1')]);
        driver.setCheckConcurrency(undefined);
        await driver.drive();
        assert.deepStrictEqual(brewer.started, [green('b1'), green('b2'), green('b3')]);
      });

      it('names the cap it counts under in the slots it gives the check of a merged tree and the status board', async () => {
        const driver = await open({ checkConcurrency: 1 });
        const slots = () => driver.checkSlots;
        assert.equal(slots()?.cap, 1);
        driver.setCheckConcurrency(3);
        assert.equal(slots()?.cap, 3);
        driver.setCheckConcurrency(undefined);
        assert.equal(slots(), undefined);
        driver.setCheckConcurrency(2);
        assert.equal(slots()?.cap, 2);
      });
    });
  });

  describe('progress (ADR 0174)', () => {
    it('passes through what its runner reports of an attempt, display fields included, and nothing for one the runner does not run', async () => {
      const shown = {
        lastProgressAt: t0,
        turnsWithoutProgress: 2,
        turn: 14,
        lastTool: { name: 'Edit', word: 'src/a.ts' },
        denied: true,
      };
      const runner: BrewerRunner = {
        ...handRunner().runner,
        progress: (ref) => (ref.batchId === 'b1' ? shown : undefined),
      };
      const driver = await open({ runner });
      assert.deepStrictEqual(driver.progress(plan('b1')), shown);
      assert.equal(driver.progress(plan('b2')), undefined);
    });
  });

  describe('an interactive step (ADR 0222)', () => {
    /** Orders `batchId` and routes it to the lauter recipe: its interactive plan#1 is scheduled. */
    const orderLauter = (batchId: string): void => {
      const issue = Number(batchId.slice(1));
      assert.equal(
        intake.issue({ kind: 'order', batchId, order: { issue } }, now).kind,
        'accepted',
      );
      const route = {
        kind: 'route',
        batchId,
        recipe: 'lauter',
        reason: 'label',
        source: 'label',
      } as const;
      assert.equal(intake.issue(route, now).kind, 'accepted');
    };

    it('parks the scheduled attempt Stuck, waiting for a session, when it opens none, and starts nothing', async () => {
      const { runner, started } = handRunner();
      orderLauter('b1');
      const driver = await open({ runner });
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(started, []);
      assert.deepStrictEqual(driver.state().batches.get('b1')?.lane, {
        kind: 'stuck',
        reason: { kind: 'waiting_for_session', stepId: 'plan' },
        options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: '2026-10-17T12:00:00.000Z',
      });
      assert.deepStrictEqual(
        types(store, 'b1').filter((type) => type === 'batch.stuck'),
        ['batch.stuck'],
      );
    });

    it('starts it when it opens sessions, and records since when the session is open', async () => {
      const { runner, started, end } = handRunner();
      orderLauter('b1');
      const driver = await open({ runner, sessions: true });
      await driver.drive();
      assert.deepStrictEqual(started, [plan('b1')]);
      const start = store
        .eventsAfter(0)
        .map(({ event }) => event)
        .find((event) => event.type === 'step.started');
      assert.equal((start as { interactiveSince?: string }).interactiveSince, t0.toISOString());
      end(plan('b1'));
      await driver.drive();
      // The next step is no session's.
      const implement = store
        .eventsAfter(0)
        .map(({ event }) => event)
        .filter((event) => event.type === 'step.started')
        .at(-1);
      assert.equal((implement as { stepId: string }).stepId, 'implement');
      assert.equal((implement as { interactiveSince?: string }).interactiveSince, undefined);
    });

    // The session of an interactive step is the engineer's own claude: its end has no claude report.
    // One that exited normally and left an out doc its schema refuses is continued by the retry,
    // with the whole conversation; any other end opens a new session (#1977).
    describe('the retry of a session whose out doc was refused (#1977)', () => {
      const ids = () => {
        let next = 0;
        return () => `0f8fad5b-d9cb-469f-a165-70867728950${next++}`;
      };
      const first = '0f8fad5b-d9cb-469f-a165-708677289500';
      const second = '0f8fad5b-d9cb-469f-a165-708677289501';
      const refusal =
        'the out doc plan.md is invalid: Unrecognized key: alternatives at subOrders[0]';
      const retry = { kind: 'retry', batchId: 'b1', by: 'ada', via: 'terminal' } as const;
      // The lauter recipe with a third attempt, so a resumed attempt can end badly too.
      const thrice = fakeRecipes({
        lauter: fakeRecipe({ steps: ['plan', 'implement'], interactive: ['plan'], maxAttempts: 3 }),
      });
      const folder = (attempt: number) =>
        join('work', 'acme.app', 'attempts', 'b1', 'plan', String(attempt));
      const failedWith = (reason: string, retryable = true): Ending => ({
        kind: 'failed',
        retryable,
        reason,
      });
      const started = () =>
        store
          .eventsAfter(0)
          .flatMap(({ event }) =>
            event.type === 'step.started' && event.stepId === 'plan' ? [event] : [],
          );
      /** A driver of the interactive recipe whose brewer resumes, over fake worktrees. */
      const openInteractive = (manager: FakeWorktrees, runner: BrewerRunner) =>
        open({
          runner,
          recipes: thrice,
          sessions: true,
          worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
          sessionId: ids(),
          resumes: () => true,
        });
      /** Ends attempt `n` with `ending`, and has a person retry the batch, which starts attempt n + 1. */
      const endAndRetry = async (
        driver: Driver,
        end: ReturnType<typeof handRunner>['end'],
        n: number,
        ending: Ending,
      ): Promise<void> => {
        end(plan('b1', n), ending);
        await driver.drive();
        assert.deepStrictEqual(driver.state().batches.get('b1')?.lane.kind, 'stuck');
        assert.equal(intake.issue(retry, now).kind, 'accepted');
        await driver.drive();
      };

      for (const [what, reason] of [
        ['invalid', refusal],
        ['missing', 'the out doc plan.md is missing'],
      ] as const) {
        it(`starts the retry in the session of the attempt whose out doc was ${what}, in the worktree it made`, async () => {
          const { runner, end, started: ran } = handRunner();
          const manager = fakeWorktrees();
          orderLauter('b1');
          const driver = await openInteractive(manager, runner);
          await driver.drive();
          await endAndRetry(driver, end, 1, failedWith(reason));
          const resumed = started().at(-1);
          assert.equal(resumed?.attempt, 2);
          assert.deepStrictEqual(resumed.session, {
            id: first,
            agent: 'claude_sub',
            resumes: first,
            worktree: folder(1),
          });
          assert.equal(resumed.worktree, undefined);
          assert.equal(resumed.interactiveSince, t0.toISOString());
          assert.deepStrictEqual(
            manager.calls.flatMap((call) => (call.kind === 'clean' ? [] : [[call.kind, call.ref]])),
            [
              ['create', plan('b1')],
              ['recreate', plan('b1')],
            ],
          );
          assert.deepStrictEqual(ran, [plan('b1'), plan('b1', 2)]);
        });
      }

      it('goes on in the same session when the attempt that continued it was refused too', async () => {
        const { runner, end, started: ran } = handRunner();
        const manager = fakeWorktrees();
        orderLauter('b1');
        const driver = await openInteractive(manager, runner);
        await driver.drive();
        await endAndRetry(driver, end, 1, failedWith(refusal));
        await endAndRetry(driver, end, 2, failedWith('the out doc plan.md is missing'));
        const third = started().at(-1);
        assert.equal(third?.attempt, 3);
        assert.deepStrictEqual(third.session, {
          id: first,
          agent: 'claude_sub',
          resumes: first,
          worktree: folder(1),
        });
        assert.deepStrictEqual(ran, [plan('b1'), plan('b1', 2), plan('b1', 3)]);
      });

      it('goes on to the next step once the retry of a refused session ends with an out doc: regression test', async () => {
        const { runner, end } = handRunner();
        orderLauter('b1');
        const driver = await openInteractive(fakeWorktrees(), runner);
        await driver.drive();
        await endAndRetry(driver, end, 1, failedWith(refusal));
        end(plan('b1', 2));
        await driver.drive();
        const finished = driver.state().batches.get('b1')?.steps.get('plan')?.attempts.get(2);
        assert.equal(finished?.phase, 'finished');
        assert.equal(finished.outcome.kind, 'succeeded');
        const next = store
          .eventsAfter(0)
          .flatMap(({ event }) =>
            event.type === 'step.started' && event.stepId === 'implement' ? [event.attempt] : [],
          );
        assert.deepStrictEqual(next, [1]);
      });

      it('starts the retry fresh, saying why, when the worktree of the session cannot be recreated', async () => {
        const { runner, end } = handRunner();
        const manager = fakeWorktrees({ refuseRecreate: () => 'The commit is no commit in clone' });
        orderLauter('b1');
        const driver = await openInteractive(manager, runner);
        await driver.drive();
        await endAndRetry(driver, end, 1, failedWith(refusal));
        const fresh = started().at(-1);
        assert.equal(fresh?.attempt, 2);
        assert.deepStrictEqual(fresh.session, {
          id: second,
          agent: 'claude_sub',
          worktree: folder(2),
          fallback:
            'the worktree of plan#1 could not be recreated: The commit is no commit in clone',
        });
        assert.equal(fresh.worktree?.path, folder(2));
      });

      it('starts the retry of an attempt that could not start fresh, with a new session, saying why: regression test', async () => {
        const { runner, end } = handRunner();
        const manager = fakeWorktrees();
        orderLauter('b1');
        const driver = await openInteractive(manager, runner);
        await driver.drive();
        const unstartable = failedWith(
          'the brewer could not start: claude was not found on PATH',
          false,
        );
        await endAndRetry(driver, end, 1, unstartable);
        const fresh = started().at(-1);
        assert.equal(fresh?.attempt, 2);
        assert.deepStrictEqual(fresh.session, {
          id: second,
          agent: 'claude_sub',
          worktree: folder(2),
          fallback: 'plan#1 has no session claude started',
        });
        assert.ok(!manager.calls.some((call) => call.kind === 'recreate'));
      });

      it('starts the retry of a session that ended with another failure fresh, with a new session: regression test', async () => {
        const { runner, end } = handRunner();
        const manager = fakeWorktrees();
        orderLauter('b1');
        const driver = await openInteractive(manager, runner);
        await driver.drive();
        await endAndRetry(driver, end, 1, failedWith('the brewer process exited with code 3'));
        const fresh = started().at(-1);
        assert.equal(fresh?.attempt, 2);
        assert.equal(fresh.session?.id, second);
        assert.equal(fresh.session?.resumes, undefined);
        assert.equal(fresh.worktree?.path, folder(2));
        assert.ok(!manager.calls.some((call) => call.kind === 'recreate'));
      });
    });
  });

  // The events of a step say when the engine started and ended it, by the driver's clock.
  describe('the time of an attempt (ADR 0436)', () => {
    it('records when it started and when it finished, by the clock of the tick that did each', async () => {
      const { runner, end } = handRunner();
      order('b1');
      const driver = await open({ runner });
      now = at(3);
      await driver.drive();
      now = at(9);
      end(plan('b1'));
      await driver.drive();
      const planEvents = store
        .eventsAfter(0)
        .map(({ event }) => event)
        .filter((event) => 'stepId' in event && event.stepId === 'plan');
      const timeOf = (type: 'step.started' | 'step.finished') => {
        const found = planEvents.find((event) => event.type === type);
        return found?.type === type && 'at' in found ? found.at : undefined;
      };
      assert.equal(timeOf('step.started'), at(3).toISOString());
      assert.equal(timeOf('step.finished'), at(9).toISOString());
    });
  });

  describe('start', () => {
    it("takes its lock, then expires its earlier run's leases before any work", async () => {
      const key = attemptKey.encode(plan('b1'));
      store.withTransaction((tx) =>
        tx.putLease({ attemptKey: key, owner: 'cellar', expiresAt: at(5) }),
      );
      const driver = await open();
      assert.deepStrictEqual(driver.started.expired, [key]);
      assert.deepStrictEqual(store.currentLeases(now), []);
      assert.equal(driver.owner, 'cellar');
    });

    it('starts nothing when its lock is refused', async () => {
      const key = attemptKey.encode(plan('b1'));
      store.withTransaction((tx) =>
        tx.putLease({ attemptKey: key, owner: 'cellar', expiresAt: at(5) }),
      );
      const refused = new DriverRunningError('cellar', 'drivers/cellar.lock', undefined);
      await assert.rejects(
        open({
          lock: () => {
            throw refused;
          },
        }),
        refused,
      );
      // The live leases of the driver that holds the lock stay.
      assert.equal(store.currentLeases(now).length, 1);
    });

    it('lets its lock go when the start fails', async () => {
      const lock = fakeLock('cellar');
      const broken: EventStore = {
        ...store,
        currentLeases: () => {
          throw new Error('the disk is gone');
        },
      };
      await assert.rejects(open({ store: broken, lock: () => lock }), /the disk is gone/);
      assert.equal(lock.held, false);
    });

    it('lets its lock go when it closes', async () => {
      const lock = fakeLock('cellar');
      const driver = await open({ lock: () => lock });
      driver.close();
      assert.equal(lock.held, false);
    });

    it('stops the runs it still has when it closes (ADR 0063)', async () => {
      const { runner, stopped } = handRunner();
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      driver.close();
      assert.deepStrictEqual(stopped, [attemptKey.encode(plan('b1'))]);
    });
  });

  describe('limits (#148)', () => {
    it("starts each attempt with the limits of that attempt, so they come from its batch's recipe", async () => {
      const asked: unknown[] = [];
      const given: AttemptLimits[] = [];
      const { runner } = handRunner();
      const limits = { ...defaultLimits, maxTurns: 7 };
      const driver = await open({
        runner: {
          ...runner,
          start: (attempt) => (given.push(attempt.limits), runner.start(attempt)),
        },
        limits: (attempt) => (asked.push(attempt), limits),
      });
      order('b1');
      order('b2');
      await driver.drive();
      assert.deepStrictEqual(asked, [plan('b1'), plan('b2')]);
      assert.deepStrictEqual(given, [limits, limits]);
    });
  });

  describe('batch leases', () => {
    it('holds the lease of a batch it brews, and lets it go once the batch is on tap', async () => {
      const { runner, end } = handRunner();
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      assert.deepStrictEqual(driver.held(), ['b1']);
      assert.equal(batchLease('b1')?.owner, 'cellar');
      end(plan('b1'));
      await driver.drive();
      end({ batchId: 'b1', stepId: 'implement', attempt: 1 });
      await driver.tick();
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'on_tap');
      assert.deepStrictEqual(driver.held(), []);
      assert.equal(batchLease('b1'), undefined);
    });

    it('renews the lease of every batch it holds on each tick', async () => {
      order('b1');
      const driver = await open();
      await driver.drive();
      assert.deepStrictEqual(batchLease('b1')?.expiresAt, at(5));
      now = at(4);
      await driver.tick();
      assert.deepStrictEqual(batchLease('b1')?.expiresAt, at(9));
    });

    it('renews the attempt lease of an attempt its runner runs on each tick, and none it does not', async () => {
      const { runner, end } = handRunner();
      order('b1');
      order('b2');
      const driver = await open({ runner });
      await driver.drive();
      // b2's plan#1 ends: its lease goes, and the tick has nothing of b2 to renew.
      end(plan('b2'), { kind: 'failed', retryable: false, reason: 'no' });
      await driver.drive();
      now = at(4);
      await driver.tick();
      assert.deepStrictEqual(
        store.currentLeases(now).map((lease) => [lease.attemptKey, lease.expiresAt]),
        [[attemptKey.encode(plan('b1')), at(9)]],
      );
    });

    it('stops a running attempt whose batch was cancelled, then lets the batch go', async () => {
      const { runner, stopped } = handRunner();
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      intake.issue({ kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' }, now);
      await driver.tick();
      assert.deepStrictEqual(stopped, [attemptKey.encode(plan('b1'))]);
      assert.deepStrictEqual(store.currentLeases(now), []);
      await driver.tick();
      assert.deepStrictEqual(driver.held(), []);
      assert.equal(batchLease('b1'), undefined);
    });

    it('skips a batch another driver holds, and takes it once that lease expired', async () => {
      const { runner, started } = handRunner();
      order('b1');
      holdFor('session-7', 'b1');
      const driver = await open({ runner });
      await driver.drive();
      assert.deepStrictEqual(started, []);
      assert.deepStrictEqual(driver.held(), []);
      now = at(5);
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b1')]);
      assert.equal(batchLease('b1')?.owner, 'cellar');
    });

    it('takes only the free batches it is told to', async () => {
      const { runner, started } = handRunner();
      order('b1');
      order('b2');
      const driver = await open({ runner, owner: 'session-7', takes: (id) => id === 'b2' });
      await driver.drive();
      assert.deepStrictEqual(started, [plan('b2')]);
      assert.deepStrictEqual(driver.held(), ['b2']);
    });

    it('lets one of two drivers on a store drive a batch', async () => {
      const cellar = handRunner();
      const session = handRunner();
      order('b1');
      const first = await open({ runner: cellar.runner });
      const second = await open({ runner: session.runner, owner: 'session-7' });
      await Promise.all([first.drive(), second.drive()]);
      assert.equal(cellar.started.length + session.started.length, 1);
      assert.deepStrictEqual(
        types(store, 'b1').filter((type) => type.startsWith('step.started')),
        ['step.started plan#1'],
      );
      assert.deepStrictEqual([first.held(), second.held()], [['b1'], []]);
      assert.equal(batchLease('b1')?.owner, 'cellar');
      // plan#2 is scheduled and nothing else keeps the second driver from starting it: the lease does.
      intake.issue({ kind: 'lose', ...plan('b1'), reason: 'the lease of cellar expired' }, now);
      await second.drive();
      assert.deepStrictEqual(session.started, []);
    });

    it('stops at the next step boundary once another driver holds its batch', async () => {
      const { runner, started, stopped, end } = handRunner();
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      // An engineer's session takes the batch over while plan#1 runs.
      store.withTransaction((tx) =>
        tx.putBatchLease({ batchId: 'b1', owner: 'session-7', expiresAt: at(30) }),
      );
      now = at(1);
      await driver.tick();
      assert.deepStrictEqual(driver.held(), []);
      assert.deepStrictEqual(stopped, [], 'the running attempt goes on');
      end(plan('b1'));
      await driver.drive();
      assert.deepStrictEqual(types(store, 'b1').slice(-3), [
        'step.started plan#1',
        'step.finished plan#1',
        'step.scheduled implement#1',
      ]);
      assert.deepStrictEqual(started, [plan('b1')], 'it starts nothing more there');
    });

    it('renews no attempt lease of a run whose attempt another driver lost meanwhile', async () => {
      const { runner, end } = handRunner();
      const host = fakeHost();
      order('b1');
      order('b2');
      const driver = await open({ runner, effects: { due: commentsDue, target: host.target } });
      await driver.drive();
      // The driver stalled past its leases: another driver took b1 over and lost its plan#1.
      now = at(6);
      store.withTransaction((tx) =>
        tx.putBatchLease({ batchId: 'b1', owner: 'session-7', expiresAt: at(11) }),
      );
      const lose = { kind: 'lose', ...plan('b1'), reason: 'the attempt was lost' } as const;
      assert.equal(intake.issue(lose, now).kind, 'accepted');
      // It goes on with a drive and an effect pass, before any tick: b2's plan#1 has a comment due.
      end(plan('b2'));
      await driver.drive();
      await driver.applyEffects();
      assert.deepStrictEqual(host.applied, ['["b2","plan",1,"comment"]']);
      assert.deepStrictEqual(
        store.currentLeases(now).map((lease) => lease.attemptKey),
        [attemptKey.encode({ batchId: 'b2', stepId: 'implement', attempt: 1 })],
        "plan#1 of b1 keeps no live lease beside the new holder's",
      );
    });

    it('applies the effects due at a tick before it starts an attempt (ADR 0355)', async () => {
      const host = fakeHost();
      // The batch's lane, due once it brews, as its label is.
      const brewing = (state: State, batchId: string): EffectKey[] =>
        state.batches.get(batchId)?.lane.kind === 'brewing' ? [{ batchId, effect: 'lane' }] : [];
      const { runner } = handRunner();
      // What the code host shows as each attempt starts.
      const shown: string[][] = [];
      order('b1');
      const driver = await open({
        runner: {
          ...runner,
          start: (attempt) => {
            shown.push([...host.applied]);
            return runner.start(attempt);
          },
        },
        effects: { due: brewing, target: host.target },
      });
      await driver.tick();
      assert.deepStrictEqual(shown, [['["b1","lane"]']]);
    });

    it('leaves a batch whose effects threw before the drive to the next tick, and says it recovered only then (ADR 0355)', async () => {
      const host = fakeHost();
      const reported: DriverNotice[] = [];
      let throws = 1;
      const due = (state: State, batchId: string): EffectKey[] => {
        if (throws-- > 0) throw new Error('the code host is down');
        return state.batches.get(batchId)?.lane.kind === 'brewing'
          ? [{ batchId, effect: 'lane' }]
          : [];
      };
      order('b1');
      const driver = await open({
        effects: { due, target: host.target },
        report: (notice) => reported.push(notice),
      });
      await driver.tick();
      assert.deepStrictEqual(host.applied, []);
      assert.deepStrictEqual(
        reported.map(({ kind }) => kind).filter((kind) => kind.startsWith('batch_')),
        ['batch_effects_failed'],
      );
      await driver.tick();
      assert.deepStrictEqual(host.applied, ['["b1","lane"]']);
      assert.deepStrictEqual(
        reported.map(({ kind }) => kind).filter((kind) => kind.startsWith('batch_')),
        ['batch_effects_failed', 'batch_recovered'],
      );
    });

    it('decides which attempt leases to renew on the events its heartbeat transaction sees', async () => {
      const { runner, end } = handRunner();
      const host = fakeHost();
      order('b1');
      order('b2');
      // Another driver's process may append as this driver's next transaction begins, after it
      // read the log.
      let beginning: (() => void) | undefined;
      const watched: EventStore = {
        ...store,
        withTransaction: (fn) => {
          const other = beginning;
          beginning = undefined;
          other?.();
          return store.withTransaction(fn);
        },
      };
      const effects = { due: commentsDue, target: host.target };
      const driver = await open({ store: watched, runner, effects });
      await driver.drive();
      end(plan('b2'));
      await driver.drive();
      // It stalled past its leases. As the heartbeat before b2's comment begins, another driver
      // takes b1 over and loses its plan#1.
      now = at(6);
      beginning = () => {
        store.withTransaction((tx) =>
          tx.putBatchLease({ batchId: 'b1', owner: 'session-7', expiresAt: at(11) }),
        );
        const lose = { kind: 'lose', ...plan('b1'), reason: 'the attempt was lost' } as const;
        assert.equal(intake.issue(lose, now).kind, 'accepted');
      };
      await driver.applyEffects();
      assert.deepStrictEqual(host.applied, ['["b2","plan",1,"comment"]']);
      assert.deepStrictEqual(
        store.currentLeases(now).map((lease) => lease.attemptKey),
        [attemptKey.encode({ batchId: 'b2', stepId: 'implement', attempt: 1 })],
        "plan#1 of b1 keeps no live lease beside the new holder's",
      );
    });

    it('renews no attempt lease of a run that Stuck abandoned while its stop takes time', async () => {
      // plan stalls after 10 minutes without progress, and a stopped run ends only when its
      // process is gone, later.
      const slow = fakeRecipes({ slow: fakeRecipe({ steps: ['plan'], stall: { minutes: 10 } }) });
      const stopped: string[] = [];
      const runner: BrewerRunner = {
        start: ({ ref }) => ({
          ended: new Promise<AttemptEnd>(() => {}),
          stop: () => stopped.push(attemptKey.encode(ref)),
        }),
        progress: () => ({ lastProgressAt: t0, turnsWithoutProgress: 0 }),
      };
      const host = fakeHost();
      // An effect of b1 comes due at minute 15.
      const note = { ...plan('b1'), effect: 'note' };
      const due = () => (now >= at(15) ? [note] : []);
      const log = createCommandLog({ store, recipes: slow });
      log.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now);
      log.issue(
        { kind: 'route', batchId: 'b1', recipe: 'slow', reason: 'r', source: 'label' },
        now,
      );
      const driver = await open({ runner, recipes: slow, effects: { due, target: host.target } });
      await driver.drive();
      for (const minute of [4, 8, 11]) {
        now = at(minute);
        await driver.tick();
      }
      // At minute 11 Stuck abandoned plan#1 and the tick stopped its run, which runs on.
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'stuck');
      assert.deepStrictEqual(stopped, [attemptKey.encode(plan('b1'))]);
      now = at(15);
      await driver.applyEffects();
      assert.deepStrictEqual(host.applied, ['["b1","plan",1,"note"]']);
      assert.deepStrictEqual(
        store.currentLeases(at(17)).map((lease) => lease.attemptKey),
        [],
        'the lease of the abandoned plan#1 ends where the last tick before it left it',
      );
    });

    it('starts no attempt whose own lease another driver holds: one that lost the batch to a takeover was starting it (ADR 0124)', async () => {
      const { runner, started } = handRunner();
      order('b1');
      const key = attemptKey.encode(plan('b1'));
      store.withTransaction((tx) =>
        tx.putLease({ attemptKey: key, owner: 'session-7', expiresAt: at(3) }),
      );
      const driver = await open({ runner });
      await driver.drive();
      assert.deepStrictEqual(started, [], 'plan#1 waits');
      now = at(3);
      await driver.drive();
      assert.deepStrictEqual(started, [plan('b1')]);
    });

    it('records no start in a batch taken over after its claim, and loses the batch (ADR 0124)', async () => {
      const { runner, started } = handRunner();
      const notices: DriverNotice[] = [];
      order('b1');
      const holder = { batchId: 'b1', owner: 'session-7', expiresAt: at(5) };
      // Once armed, the second read of b1's lease (the start's, after the claim's) finds the
      // lease taken over in between.
      let armed = false;
      let reads = 0;
      const takenOver: EventStore = {
        ...store,
        withTransaction: (fn) =>
          store.withTransaction((tx) =>
            fn({
              ...tx,
              batchLease: (batchId) => {
                if (armed && ++reads === 2) tx.putBatchLease(holder);
                return tx.batchLease(batchId);
              },
            }),
          ),
      };
      const driver = await open({
        runner,
        store: takenOver,
        report: (notice) => notices.push(notice),
      });
      armed = true;
      await driver.drive();
      assert.deepStrictEqual(started, []);
      assert.ok(!store.eventsAfter(0).some(({ event }) => event.type === 'step.started'));
      assert.deepStrictEqual(
        notices.filter((notice) => notice.kind === 'batch_lost'),
        [{ kind: 'batch_lost', batchId: 'b1', holder }],
      );
      assert.deepStrictEqual(driver.held(), []);
    });

    describe('a retry while the run that Stuck abandoned still holds its lease (#150)', () => {
      // plan stalls after 10 minutes without progress; a stopped run ends only when the test
      // ends it, or never.
      const slow = fakeRecipes({ slow: fakeRecipe({ steps: ['plan'], stall: { minutes: 10 } }) });
      const leased = (when: Date): string[] =>
        store.currentLeases(when).map((lease) => lease.attemptKey);

      /** Drives b1 until Stuck abandoned plan#1 at minute 11, then retries it: plan#2 is scheduled. */
      const abandonAndRetry = async (options: Partial<DriverOptions> = {}) => {
        const ends = new Map<string, (end: AttemptEnd) => void>();
        const started: string[] = [];
        const runner: BrewerRunner = {
          start: ({ ref }) => {
            const key = attemptKey.encode(ref);
            started.push(key);
            return {
              ended: new Promise<AttemptEnd>((resolve) => ends.set(key, resolve)),
              stop: () => {},
            };
          },
          progress: () => ({ lastProgressAt: t0, turnsWithoutProgress: 0 }),
        };
        const log = createCommandLog({ store, recipes: slow });
        log.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now);
        log.issue(
          { kind: 'route', batchId: 'b1', recipe: 'slow', reason: 'r', source: 'label' },
          now,
        );
        const driver = await open({ runner, recipes: slow, ...options });
        await driver.drive();
        for (const minute of [4, 8, 11]) {
          now = at(minute);
          await driver.tick();
        }
        assert.equal(driver.state().batches.get('b1')?.lane.kind, 'stuck');
        const retry = { kind: 'retry', batchId: 'b1', by: 'octocat', via: 'terminal' } as const;
        assert.equal(log.issue(retry, now).kind, 'accepted');
        return { driver, started, ends };
      };

      it('starts the new attempt only once the lease of the abandoned one expired', async () => {
        const { driver, started } = await abandonAndRetry();
        await driver.drive();
        assert.deepStrictEqual(started, [attemptKey.encode(plan('b1'))], 'plan#2 waits');
        assert.deepStrictEqual(leased(now), [attemptKey.encode(plan('b1'))]);
        // The tick at minute 11 renewed plan#1's lease until minute 16, and nothing renews it now.
        now = at(16);
        await driver.tick();
        assert.deepStrictEqual(started, [plan('b1'), plan('b1', 2)].map(attemptKey.encode));
        assert.deepStrictEqual(leased(now), [attemptKey.encode(plan('b1', 2))]);
      });

      it('says once that the new attempt waits for the lease, and not after it started (#155)', async () => {
        const notices: DriverNotice[] = [];
        const { driver, started } = await abandonAndRetry({
          report: (notice) => notices.push(notice),
        });
        const waits = () => notices.filter((notice) => notice.kind === 'waiting_for_lease');
        await driver.drive();
        await driver.drive();
        now = at(13);
        await driver.tick();
        assert.deepStrictEqual(waits(), [
          {
            kind: 'waiting_for_lease',
            ref: plan('b1', 2),
            waitsFor: plan('b1'),
            expiresAt: at(16),
          },
        ]);
        now = at(16);
        await driver.tick();
        assert.deepStrictEqual(started, [plan('b1'), plan('b1', 2)].map(attemptKey.encode));
        now = at(17);
        await driver.tick();
        assert.equal(waits().length, 1, 'nothing more once plan#2 started');
      });

      it('starts the new attempt as soon as the abandoned run ended', async () => {
        const { driver, started, ends } = await abandonAndRetry();
        await driver.drive();
        assert.deepStrictEqual(started, [attemptKey.encode(plan('b1'))], 'plan#2 waits');
        now = at(12);
        ends.get(attemptKey.encode(plan('b1')))?.({ ending: { kind: 'cancelled' } });
        await driver.drive();
        assert.deepStrictEqual(started, [plan('b1'), plan('b1', 2)].map(attemptKey.encode));
        assert.deepStrictEqual(leased(now), [attemptKey.encode(plan('b1', 2))]);
      });

      it('waits for no lease of another batch or another step', async () => {
        const { driver, started, ends } = await abandonAndRetry();
        now = at(12);
        ends.get(attemptKey.encode(plan('b1')))?.({ ending: { kind: 'cancelled' } });
        const others = [plan('b2'), { batchId: 'b1', stepId: 'implement', attempt: 1 }];
        store.withTransaction((tx) => {
          for (const ref of others) {
            tx.putLease({
              attemptKey: attemptKey.encode(ref),
              owner: 'session-7',
              expiresAt: at(30),
            });
          }
        });
        await driver.drive();
        assert.deepStrictEqual(started, [plan('b1'), plan('b1', 2)].map(attemptKey.encode));
      });

      it('lets the deadline of the waiting attempt pass when it is shorter than the lease', async () => {
        // A two-hour lease: the tick at minute 11 renewed plan#1's lease until minute 131, past
        // plan#2's deadline at minute 71.
        const { driver, started } = await abandonAndRetry({ leaseMs: 120 * minute });
        await driver.drive();
        now = at(72);
        await driver.tick();
        const lane = driver.state().batches.get('b1')?.lane;
        assert.equal(lane?.kind, 'stuck');
        assert.deepStrictEqual(lane.reason, {
          kind: 'deadline_passed',
          stepId: 'plan',
          deadlineAt: at(71).toISOString(),
        });
        assert.deepStrictEqual(started, [attemptKey.encode(plan('b1'))], 'plan#2 never started');
      });
    });

    it('reports a batch it lost to another driver', async () => {
      order('b1');
      const notices: unknown[] = [];
      const driver = await open({ report: (notice) => notices.push(notice) });
      await driver.drive();
      const holder = { batchId: 'b1', owner: 'session-7', expiresAt: at(30) };
      store.withTransaction((tx) => tx.putBatchLease(holder));
      await driver.tick();
      assert.deepStrictEqual(notices, [{ kind: 'batch_lost', batchId: 'b1', holder }]);
    });

    it('drives on the batches its owner held when it starts again', async () => {
      const first = handRunner();
      order('b1');
      const before = await open({ runner: first.runner });
      await before.drive();
      before.close();
      drivers.splice(0);
      // The process died with plan#1 running; the same owner starts again, taking nothing new.
      const second = handRunner();
      const after = await open({ runner: second.runner, takes: () => false });
      assert.deepStrictEqual(after.held(), ['b1']);
      await after.tick();
      assert.deepStrictEqual(second.started, [plan('b1', 2)]);
    });

    it('drives on only the batches drivesOn keeps of those its owner held, and lets the others lapse (ADR 0123)', async () => {
      order('b1');
      order('b2');
      const before = await open({ owner: 'session-7' });
      await before.drive();
      before.close();
      drivers.splice(0);
      const left = batchLease('b1')?.expiresAt;
      // An interactive driver for b2 alone: b1, which its owner left, is not driven or renewed.
      const second = handRunner();
      const after = await open({
        owner: 'session-7',
        runner: second.runner,
        takes: (id) => id === 'b2',
        drivesOn: () => false,
      });
      assert.deepStrictEqual(after.held(), []);
      now = at(1);
      await after.tick();
      assert.deepStrictEqual(after.held(), ['b2']);
      assert.deepStrictEqual(batchLease('b1')?.expiresAt, left);
      assert.ok(second.started.every(({ batchId }) => batchId === 'b2'));
    });
  });

  describe('attempt worktrees (ADR 0037)', () => {
    const worktreesOf = (manager: FakeWorktrees) => ({
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
    });

    it('records the worktree of each attempt, and cleans them once the batch ended', async () => {
      const { runner, end } = handRunner();
      const manager = fakeWorktrees();
      const notices: DriverNotice[] = [];
      order('b1');
      const driver = await open({
        runner,
        ...worktreesOf(manager),
        report: (notice) => notices.push(notice),
      });
      await driver.drive();
      const start = store.eventsAfter(0).at(-1)?.event;
      assert.equal(start?.type === 'step.started' && start.worktree?.commit, FAKE_COMMIT);
      end(plan('b1'));
      await driver.drive();
      end({ batchId: 'b1', stepId: 'implement', attempt: 1 });
      await driver.drive();
      await driver.cleaning();
      assert.deepStrictEqual(
        manager.cleans().map(({ scope }) => scope),
        [{}, { batchId: 'b1' }],
      );
      assert.deepStrictEqual(
        notices.map((notice) => notice.kind),
        ['cleaned'],
      );
    });

    /** The `tip` of each step.finished of `batchId`, by attempt, in the order they were recorded. */
    const finishedTips = (batchId: string): [string, string | undefined][] =>
      store
        .eventsAfter(0)
        .flatMap(({ event }) =>
          event.type === 'step.finished' && event.batchId === batchId
            ? [[`${event.stepId}#${event.attempt}`, event.tip] as [string, string | undefined]]
            : [],
        );

    it('records the tip of the branch of each attempt that succeeded when it finishes, which the cleanup then removes (ADR 0478)', async () => {
      const { runner, end } = handRunner();
      const planTip = 'e'.repeat(40);
      const implementTip = 'f'.repeat(40);
      const manager = fakeWorktrees({
        tips: { 'foedrum/b1/plan/1': planTip, 'foedrum/b1/implement/1': implementTip },
      });
      order('b1');
      const driver = await open({ runner, ...worktreesOf(manager) });
      await driver.drive();
      end(plan('b1'));
      await driver.drive();
      end({ batchId: 'b1', stepId: 'implement', attempt: 1 });
      await driver.drive();
      assert.deepStrictEqual(finishedTips('b1'), [
        ['plan#1', planTip],
        ['implement#1', implementTip],
      ]);
    });

    it('records no tip for an attempt that did not succeed: regression test', async () => {
      const { runner, end } = handRunner();
      const manager = fakeWorktrees();
      order('b1');
      const driver = await open({ runner, ...worktreesOf(manager) });
      await driver.drive();
      end(plan('b1'), { kind: 'failed', retryable: false, reason: 'tests fail' });
      await driver.drive();
      assert.deepStrictEqual(finishedTips('b1'), [['plan#1', undefined]]);
    });

    /** `manager` whose `tip` throws for its first `failures` reads, then answers as `manager` does. */
    const unreadableTip = (manager: FakeWorktrees, failures: number) => {
      let reads = 0;
      const flaky: FakeWorktrees = {
        ...manager,
        async tip(ref) {
          reads++;
          if (reads <= failures)
            throw new Error('fatal: Unable to create index.lock: File exists.');
          return manager.tip(ref);
        },
      };
      return { flaky, reads: () => reads };
    };

    /** How the first attempt of plan of `batchId` finished, as the store recorded it. */
    const planEnd = (batchId: string) =>
      store
        .eventsAfter(0)
        .flatMap(({ event }) =>
          event.type === 'step.finished' &&
          event.batchId === batchId &&
          event.stepId === 'plan' &&
          event.attempt === 1
            ? [event]
            : [],
        );

    it('reads the tip again once when the first read throws, and records the success with it (#1754)', async () => {
      const { runner, end } = handRunner();
      const planTip = 'e'.repeat(40);
      const { flaky, reads } = unreadableTip(
        fakeWorktrees({ tips: { 'foedrum/b1/plan/1': planTip } }),
        1,
      );
      order('b1');
      const driver = await open({ runner, ...worktreesOf(flaky) });
      await driver.drive();
      end(plan('b1'));
      await driver.drive();
      assert.equal(reads(), 2);
      assert.deepStrictEqual(finishedTips('b1'), [['plan#1', planTip]]);
      assert.equal(planEnd('b1')[0]?.outcome.kind, 'succeeded');
    });

    it('ends the attempt as a retryable failure naming the git error when the tip cannot be read twice (#1754)', async () => {
      const { runner, end } = handRunner();
      const { flaky, reads } = unreadableTip(fakeWorktrees(), Number.POSITIVE_INFINITY);
      order('b1');
      const driver = await open({ runner, ...worktreesOf(flaky) });
      await driver.drive();
      end(plan('b1'));
      await driver.drive();
      // One read and the one more, no third.
      assert.equal(reads(), 2);
      const [recorded, ...others] = planEnd('b1');
      assert.deepStrictEqual(others, []);
      assert.equal(recorded?.tip, undefined);
      const outcome = recorded?.outcome;
      assert.equal(outcome?.kind, 'failed');
      assert.equal(outcome?.kind === 'failed' && outcome.retryable, true);
      assert.match(
        outcome?.kind === 'failed' ? outcome.reason : '',
        /Unable to create index\.lock: File exists/,
      );
    });

    it('makes no worktree of an attempt another driver leased after the pass read its leases (ADR 0124)', async () => {
      const { runner, started } = handRunner();
      const manager = fakeWorktrees();
      order('b1');
      const key = attemptKey.encode(plan('b1'));
      const other = { attemptKey: key, owner: 'session-7', expiresAt: at(5) };
      // Once armed, the first transaction of the drive (the claim) ends with session-7, which lost
      // the batch to a takeover, leasing plan#1 to start it.
      let armed = false;
      const late: EventStore = {
        ...store,
        withTransaction: (fn) => {
          const result = store.withTransaction(fn);
          if (armed) {
            armed = false;
            store.withTransaction((tx) => tx.putLease(other));
          }
          return result;
        },
      };
      const driver = await open({ runner, store: late, ...worktreesOf(manager) });
      armed = true;
      await driver.drive();
      assert.deepStrictEqual(started, []);
      assert.deepStrictEqual(
        manager.calls.filter((call) => call.kind === 'create'),
        [],
      );
      assert.deepStrictEqual(store.currentLeases(now), [other]);
    });

    it("keeps another driver's lease of an attempt whose worktree it could not make (ADR 0124)", async () => {
      const { runner } = handRunner();
      const key = attemptKey.encode(plan('b1'));
      const other = { attemptKey: key, owner: 'session-7', expiresAt: at(5) };
      // While the first worktree is made, another driver leases the attempt; then the make fails.
      let creates = 0;
      const manager: FakeWorktrees = {
        ...fakeWorktrees(),
        create: async () => {
          if (creates++ === 0) store.withTransaction((tx) => tx.putLease(other));
          throw new Error('the folder is in the way');
        },
      };
      order('b1');
      const driver = await open({ runner, ...worktreesOf(manager) });
      await driver.drive();
      assert.deepStrictEqual(store.currentLeases(now), [other]);
    });

    it('gives the cleanup the out doc of each attempt of the ended batch (ADR 0081)', async () => {
      const { runner, end } = handRunner();
      const manager = fakeWorktrees();
      order('b1');
      const driver = await open({
        runner,
        ...worktreesOf(manager),
        outDoc: ({ stepId }) => `${stepId}.md`,
      });
      await driver.drive();
      end(plan('b1'));
      await driver.drive();
      end({ batchId: 'b1', stepId: 'implement', attempt: 1 });
      await driver.drive();
      await driver.cleaning();
      assert.deepStrictEqual(
        manager.cleans().at(-1)?.claims.outDocs,
        new Map([
          ['b1/plan/1', 'plan.md'],
          ['b1/implement/1', 'implement.md'],
        ]),
      );
    });

    it("starts each attempt's worktree at the task tree: the base, then the latest success's branch (ADR 0066)", async () => {
      const { runner, end } = handRunner();
      const manager = fakeWorktrees();
      order('b1');
      const driver = await open({ runner, ...worktreesOf(manager) });
      await driver.drive();
      end(plan('b1'));
      await driver.drive();
      const implement = (attempt: number) => ({ batchId: 'b1', stepId: 'implement', attempt });
      end(implement(1), { kind: 'failed', retryable: true, reason: 'tests fail' });
      await driver.drive();
      assert.deepStrictEqual(
        manager.calls.flatMap((call) =>
          call.kind === 'create' ? [`${call.ref.stepId}#${call.ref.attempt} ${call.base}`] : [],
        ),
        [
          'plan#1 origin/main',
          'implement#1 refs/heads/foedrum/b1/plan/1',
          // A retry starts where the failed attempt started.
          'implement#2 refs/heads/foedrum/b1/plan/1',
        ],
      );
    });

    it('starts the next step at the commits of the one before it, and a retry not at those of the failed attempt (ADR 0066)', async () => {
      const { runner, end } = handRunner();
      const planTip = '1'.repeat(40);
      const junkTip = '2'.repeat(40);
      const manager = fakeWorktrees({
        tips: { 'foedrum/b1/plan/1': planTip, 'foedrum/b1/implement/1': junkTip },
      });
      order('b1');
      const driver = await open({ runner, ...worktreesOf(manager) });
      await driver.drive();
      end(plan('b1'));
      await driver.drive();
      const implement = (attempt: number) => ({ batchId: 'b1', stepId: 'implement', attempt });
      end(implement(1), { kind: 'failed', retryable: true, reason: 'tests fail' });
      await driver.drive();
      assert.deepStrictEqual(
        store
          .eventsAfter(0)
          .flatMap(({ event }) =>
            event.type === 'step.started' && event.worktree !== undefined
              ? [`${event.stepId}#${event.attempt} ${event.worktree.commit}`]
              : [],
          ),
        [`plan#1 ${FAKE_COMMIT}`, `implement#1 ${planTip}`, `implement#2 ${planTip}`],
      );
    });

    it("records each attempt's worktree as its manager gave it: repository, path, branch and commit", async () => {
      const { runner, end } = handRunner();
      const planTip = '1'.repeat(40);
      const manager = fakeWorktrees({ tips: { 'foedrum/b1/plan/1': planTip } });
      order('b1');
      const driver = await open({ runner, ...worktreesOf(manager) });
      await driver.drive();
      end(plan('b1'));
      await driver.drive();
      assert.deepStrictEqual(
        store
          .eventsAfter(0)
          .flatMap(({ event }) => (event.type === 'step.started' ? [event.worktree] : [])),
        [
          {
            repo: 'acme/app',
            path: join(manager.root, 'b1', 'plan', '1'),
            branch: 'foedrum/b1/plan/1',
            commit: FAKE_COMMIT,
          },
          {
            repo: 'acme/app',
            path: join(manager.root, 'b1', 'implement', '1'),
            branch: 'foedrum/b1/implement/1',
            commit: planTip,
          },
        ],
      );
    });

    it("starts a Gauger sent back after the code at the blocked round's tip, and the code again after the red proof (ADR 0358, ADR 1798d)", async () => {
      const { runner, end } = handRunner();
      // The Gauger's second round commits the older test's update, as a real one does; its red
      // proof runs after it whatever its tip.
      const manager = fakeWorktrees({ tips: { 'foedrum/b1/gauge/2': 'e'.repeat(40) } });
      intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now);
      const route = { kind: 'route', batchId: 'b1', recipe: 'brut', reason: 'label' } as const;
      intake.issue({ ...route, source: 'label' }, now);
      const driver = await open({ runner, ...worktreesOf(manager) });
      const ref = (stepId: string, attempt = 1) => ({ batchId: 'b1', stepId, attempt });
      const walk: [AttemptRef, Ending?][] = [
        [ref('gauge')],
        [ref('red')],
        [ref('implement')],
        // An older test fails on the code.
        [ref('green'), { kind: 'failed', retryable: false, reason: '1 test failing: older' }],
        // The Cellarman may not change it: it says so.
        [
          ref('implement', 2),
          { kind: 'blocked', blockerKind: 'findings', summary: 'older is wrong' },
        ],
        [ref('gauge', 2)],
        [ref('red', 2)],
        [ref('implement', 3)],
      ];
      await driver.drive();
      for (const [attempt, ending] of walk) {
        end(attempt, ending);
        await driver.drive();
      }
      assert.deepStrictEqual(
        manager.calls.flatMap((call) =>
          call.kind === 'create' ? [`${call.ref.stepId}#${call.ref.attempt} ${call.base}`] : [],
        ),
        [
          'gauge#1 origin/main',
          'red#1 refs/heads/foedrum/b1/gauge/1',
          'implement#1 refs/heads/foedrum/b1/red/1',
          'green#1 refs/heads/foedrum/b1/implement/1',
          'implement#2 refs/heads/foedrum/b1/implement/1',
          // On the code the blocked round committed, not before it: the Gauger updates the older
          // test where the Cellarman found it wrong.
          'gauge#2 refs/heads/foedrum/b1/implement/2',
          'red#2 refs/heads/foedrum/b1/gauge/2',
          // The Cellarman after the Gauger starts at its tip, which holds that code.
          'implement#3 refs/heads/foedrum/b1/red/2',
          'green#2 refs/heads/foedrum/b1/implement/3',
        ],
      );
    });

    describe('a Cellarman round that commits a fix and ends blocked on findings (ADR 1798d)', () => {
      const ref = (stepId: string, attempt = 1) => ({ batchId: 'b1', stepId, attempt });
      const blockedTip = 'e'.repeat(40);
      const gaugeTip = 'f'.repeat(40);
      const blockedEnd = {
        kind: 'blocked',
        blockerKind: 'findings',
        summary: 'older is wrong',
      } as const;
      /** The batch up to its Gauger's second round, started: code, a fix that ends blocked, the Gauger. */
      const toSecondRound = async () => {
        const { runner, end } = handRunner();
        const manager = fakeWorktrees({
          tips: { 'foedrum/b1/implement/2': blockedTip, 'foedrum/b1/gauge/2': gaugeTip },
        });
        intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now);
        const route = { kind: 'route', batchId: 'b1', recipe: 'brut', reason: 'label' } as const;
        intake.issue({ ...route, source: 'label' }, now);
        const driver = await open({ runner, ...worktreesOf(manager) });
        await driver.drive();
        const walk: [AttemptRef, Ending?][] = [
          [ref('gauge')],
          [ref('red')],
          [ref('implement')],
          [ref('green'), { kind: 'failed', retryable: false, reason: '1 test failing: older' }],
          [ref('implement', 2), blockedEnd],
        ];
        for (const [attempt, ending] of walk) {
          end(attempt, ending);
          await driver.drive();
        }
        return { driver, manager, end };
      };
      const started = () =>
        store.eventsAfter(0).flatMap(({ event }) => (event.type === 'step.started' ? [event] : []));

      it("records the tip of the blocked round's branch, as the end of a succeeded round does", async () => {
        await toSecondRound();
        const finished = store
          .eventsAfter(0)
          .flatMap(({ event }) =>
            event.type === 'step.finished' && event.stepId === 'implement' && event.attempt === 2
              ? [event]
              : [],
          );
        assert.equal(finished.length, 1);
        assert.equal(finished[0]?.tip, blockedTip);
      });

      it("starts the Gauger's round at the blocked tip, holding the fix", async () => {
        await toSecondRound();
        const round = started().find((event) => event.stepId === 'gauge' && event.attempt === 2);
        assert.equal(round?.worktree?.commit, blockedTip);
      });

      it("starts the last code round at the Gauger's tip, through the red proof that follows the Gauger: regression test", async () => {
        const { driver, manager, end } = await toSecondRound();
        for (const attempt of [ref('gauge', 2), ref('red', 2)]) {
          end(attempt);
          await driver.drive();
        }
        const last = manager.calls.flatMap((call) =>
          call.kind === 'create' && call.ref.stepId === 'implement' && call.ref.attempt === 3
            ? [call.base]
            : [],
        );
        assert.deepStrictEqual(last, ['refs/heads/foedrum/b1/red/2']);
        const round = started().find(
          (event) => event.stepId === 'implement' && event.attempt === 3,
        );
        assert.ok(round !== undefined);
        // The red proof's worktree started at the Gauger's tip and holds what the Gauger wrote.
        const red = started().find((event) => event.stepId === 'red' && event.attempt === 2);
        assert.equal(red?.worktree?.commit, gaugeTip);
      });
    });

    describe('after a rewind (ADR 0066)', () => {
      const implement = (attempt: number) => ({ batchId: 'b1', stepId: 'implement', attempt });
      const sha = 'd'.repeat(40);
      /** Brews plan, gets implement#1 Stuck, and rewinds to implement with `shas`. */
      const rewindTo = async (shas: Record<string, string>) => {
        const { runner, end } = handRunner();
        const manager = fakeWorktrees();
        order('b1');
        const driver = await open({ runner, ...worktreesOf(manager) });
        await driver.drive();
        end(plan('b1'));
        await driver.drive();
        end(implement(1), { kind: 'failed', retryable: false, reason: 'tests fail' });
        await driver.drive();
        assert.equal(driver.state().batches.get('b1')?.lane.kind, 'stuck');
        const rewind = { kind: 'rewind', batchId: 'b1', toStepId: 'implement', shas } as const;
        const by = { by: 'octocat', via: 'terminal' } as const;
        assert.equal(intake.issue({ ...rewind, ...by }, now).kind, 'accepted');
        await driver.drive();
        const creates = manager.calls.flatMap((call) =>
          call.kind === 'create' ? [`${call.ref.stepId}#${call.ref.attempt} ${call.base}`] : [],
        );
        return { creates, events: store.eventsAfter(0).map(({ event }) => event) };
      };

      it("starts the next attempt at the rewind's commit of the batch's repository", async () => {
        const { creates } = await rewindTo({ 'acme/app': sha });
        assert.deepStrictEqual(creates.at(-1), `implement#2 ${sha}`);
      });

      it('fails the attempt retryably, making no worktree, when the rewind names no commit of it', async () => {
        const { creates, events } = await rewindTo({ 'acme/lib': sha });
        assert.equal(creates.length, 2, 'no worktree for implement#2');
        const finished = events.find(
          (event) =>
            event.type === 'step.finished' && event.stepId === 'implement' && event.attempt === 2,
        );
        assert.deepStrictEqual(finished?.type === 'step.finished' && finished.outcome, {
          kind: 'failed',
          retryable: true,
          reason:
            'the attempt could not get its worktree: the rewind of batch b1 names no commit of acme/app',
        });
      });
    });

    it('fails an attempt that cannot get its worktree retryably, and lets its lease go', async () => {
      const { runner, started } = handRunner();
      order('b1');
      const manager = fakeWorktrees({
        refuse: (ref) => (ref.attempt === 1 ? 'the worktree is in the way' : undefined),
      });
      const driver = await open({ runner, ...worktreesOf(manager) });
      await driver.drive();
      assert.deepStrictEqual(types(store, 'b1').slice(-4), [
        'step.started plan#1',
        'step.finished plan#1',
        'step.scheduled plan#2',
        'step.started plan#2',
      ]);
      assert.deepStrictEqual(started, [plan('b1', 2)]);
      assert.deepStrictEqual(
        store.currentLeases(now).map((lease) => lease.attemptKey),
        [attemptKey.encode(plan('b1', 2))],
      );
    });

    it('lets the lease go when the batch was cancelled while its worktree was made', async () => {
      const { runner, started } = handRunner();
      order('b1');
      const manager = fakeWorktrees();
      const create = manager.create.bind(manager);
      manager.create = async (ref, base) => {
        intake.issue({ kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' }, now);
        return create(ref, base);
      };
      const driver = await open({ runner, ...worktreesOf(manager) });
      await driver.drive();
      assert.deepStrictEqual(started, []);
      assert.deepStrictEqual(store.currentLeases(now), []);
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'cancelled');
      await driver.cleaning();
      // After the repair at its start, the worktree it made is cleaned once its lease went.
      assert.deepStrictEqual(
        manager.cleans().map(({ claims, scope }) => [claims.leased, scope]),
        [
          [[], {}],
          [[], { batchId: 'b1' }],
        ],
      );
    });

    it('cleans a cancelled batch again once the lease of a run that never ended expired (#144)', async () => {
      // The run's process died with the runner: its stop ends nothing, and it reports no progress,
      // so its lease is not renewed.
      const runner: BrewerRunner = {
        start: () => ({ ended: new Promise<AttemptEnd>(() => {}), stop: () => {} }),
        progress: () => undefined,
      };
      const manager = fakeWorktrees();
      order('b1');
      const driver = await open({ runner, ...worktreesOf(manager) });
      await driver.drive();
      intake.issue({ kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' }, now);
      // Cleaned while plan#1's lease is alive: the manager keeps its worktree.
      await driver.tick();
      await driver.cleaning();
      const scopes = () => manager.cleans().map(({ scope }) => scope);
      assert.deepStrictEqual(scopes(), [{}, { batchId: 'b1' }]);
      // Not again while the lease is alive.
      now = at(2);
      await driver.tick();
      await driver.cleaning();
      assert.deepStrictEqual(scopes(), [{}, { batchId: 'b1' }], 'while the lease is alive');
      now = at(6);
      await driver.tick();
      await driver.cleaning();
      assert.deepStrictEqual(scopes(), [{}, { batchId: 'b1' }, { batchId: 'b1' }]);
      // The first cleanup kept plan#1's worktree under its lease; the second one claims it no more.
      const leased = () => manager.cleans().map(({ claims }) => claims.leased);
      assert.deepStrictEqual(leased().slice(1), [[plan('b1')], []]);
      now = at(7);
      await driver.tick();
      await driver.cleaning();
      assert.deepStrictEqual(scopes(), [{}, { batchId: 'b1' }, { batchId: 'b1' }], 'once');
    });

    it('cleans it again also when the lease expired while the first cleanup ran (#144)', async () => {
      const runner: BrewerRunner = {
        start: () => ({ ended: new Promise<AttemptEnd>(() => {}), stop: () => {} }),
        progress: () => undefined,
      };
      const manager = fakeWorktrees();
      const clean = manager.clean.bind(manager);
      // The batch's cleanup reads the claims while plan#1's lease is alive, and its git steps
      // take until that lease has expired.
      manager.clean = async (claims, scope) => {
        const report = await clean(claims, scope);
        if (scope?.batchId !== undefined) now = at(6);
        return report;
      };
      order('b1');
      const driver = await open({ runner, ...worktreesOf(manager) });
      await driver.drive();
      intake.issue({ kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' }, now);
      await driver.tick();
      await driver.cleaning();
      now = at(7);
      await driver.tick();
      await driver.cleaning();
      assert.deepStrictEqual(
        manager.cleans().map(({ scope }) => scope),
        [{}, { batchId: 'b1' }, { batchId: 'b1' }],
      );
      assert.deepStrictEqual(
        manager.cleans().map(({ claims }) => claims.leased),
        [[], [plan('b1')], []],
        'the second cleanup claims the worktree no more',
      );
    });
  });

  describe('the merge of the base before the last check (ADR 0164)', () => {
    const BASE = 'b'.repeat(40);
    const MERGED = 'c'.repeat(40);
    const implement = { batchId: 'b1', stepId: 'implement', attempt: 1 };
    const green = { batchId: 'b1', stepId: 'green', attempt: 1 };
    /** A merge whose base is at BASE, and whose worktree merges as `merges` says. */
    const fakeMerge = (
      merges: () => WorktreeMerged = () => ({ kind: 'merged', commit: MERGED }),
    ) => {
      const calls: string[] = [];
      let head = FAKE_COMMIT;
      // A merge left in progress, which outlives the run that left it.
      let pending: PendingMerge | undefined;
      let fetches: () => string = () => BASE;
      const merge: BaseMerge = {
        base: 'main',
        push: {
          baseTip: async (base) => {
            calls.push(`fetch ${base}`);
            return fetches();
          },
          // The merge commit holds the base.
          isAncestor: async (commit, of) => commit === of || (commit === BASE && of === MERGED),
        },
        worktree: {
          head: async () => head,
          parents: async (_path, commit) => (commit === MERGED ? [FAKE_COMMIT, BASE] : []),
          abort: async () => {
            calls.push('abort');
            pending = undefined;
          },
          pending: async () => pending,
          dirty: async () => false,
          merge: async (path, commit, message, _signal, keep) => {
            calls.push(`merge ${commit} into ${path}: ${message}${keep === true ? ', kept' : ''}`);
            const merged = merges();
            if (merged.kind === 'merged') head = merged.commit;
            if (merged.kind === 'kept') pending = { tip: commit, files: merged.files };
            return merged;
          },
        },
      };
      return {
        merge,
        calls,
        /** A merge in progress in every worktree, as a killed run or a brewer left it. */
        leave: (left: PendingMerge | undefined) => {
          pending = left;
        },
        /** The brewer resolved the files and committed the merge. */
        conclude: () => {
          pending = undefined;
          head = MERGED;
        },
        /** HEAD moved to `commit`, a commit of the brewer's that is no merge. */
        move: (commit: string) => {
          head = commit;
        },
        failFetch: (message: string) => {
          fetches = () => {
            throw new Error(message);
          };
        },
      };
    };
    const orderNip = (): void => {
      intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now);
      const route = { kind: 'route', batchId: 'b1', recipe: 'nip', reason: 'label' } as const;
      intake.issue({ ...route, source: 'label' }, now);
    };
    const brewToGreen = async (merge: BaseMerge, more: Partial<DriverOptions> = {}) => {
      const hand = handRunner();
      const manager = fakeWorktrees();
      orderNip();
      const driver = await open({
        runner: hand.runner,
        worktrees: [{ repo: 'acme/app', base: 'origin/main', manager, merge }],
        ...more,
      });
      await driver.drive();
      assert.deepStrictEqual(hand.started, [implement]);
      hand.end(implement);
      await driver.drive();
      return { driver, hand, manager };
    };
    const greenPath = join('work', 'acme.app', 'attempts', 'b1', 'green', '1');
    const ledgerOf = (driver: Driver) =>
      driver.state().effects.get(effectKey.encode(baseMergeKey(green)));

    it('merges the base into the worktree of the last check before it runs, through the ledger', async () => {
      const { merge, calls } = fakeMerge();
      const { driver, hand } = await brewToGreen(merge);
      assert.deepStrictEqual(hand.started, [implement, green]);
      assert.deepStrictEqual(calls, [
        'abort',
        'fetch main',
        `merge ${BASE} into ${greenPath}: Merge main before green`,
      ]);
      assert.deepStrictEqual(ledgerOf(driver), { base: BASE, merged: MERGED });
      // A step that does not merge the base never fetched it.
      assert.equal(calls.filter((call) => call === 'fetch main').length, 1);
    });

    it('merges nothing when the base holds nothing new, and runs the check', async () => {
      const { merge, calls } = fakeMerge();
      merge.push.isAncestor = async () => true;
      const { driver, hand } = await brewToGreen(merge);
      assert.deepStrictEqual(hand.started, [implement, green]);
      assert.deepStrictEqual(calls, ['abort', 'fetch main']);
      assert.deepStrictEqual(ledgerOf(driver), { base: BASE });
    });

    it('leaves the batch Stuck on a divergence, naming the files, when the merge conflicts', async () => {
      const { merge } = fakeMerge(() => ({ kind: 'conflicts', files: ['a.ts', 'b.ts'] }));
      const { driver, hand } = await brewToGreen(merge);
      assert.deepStrictEqual(hand.started, [implement]);
      assert.deepStrictEqual(ledgerOf(driver), { base: BASE, conflicts: ['a.ts', 'b.ts'] });
      const lane = driver.state().batches.get('b1')?.lane;
      assert.ok(lane?.kind === 'stuck');
      assert.deepStrictEqual(lane.reason, {
        kind: 'blocked',
        stepId: 'green',
        blockerKind: 'divergence',
        summary: 'conflicts with main in a.ts, b.ts',
      });
      assert.deepStrictEqual(store.currentLeases(now), []);
    });

    it('fails the attempt retryably, recording nothing, when the base cannot be fetched', async () => {
      const { merge, failFetch } = fakeMerge();
      // A fetch GitHub answers: one that cannot reach it spends no attempt (#2131).
      failFetch("git fetch failed: fatal: couldn't find remote ref refs/heads/main");
      const { driver, hand } = await brewToGreen(merge);
      assert.deepStrictEqual(hand.started, [implement]);
      assert.equal(ledgerOf(driver), undefined);
      const attempt = driver.state().batches.get('b1')?.steps.get('green')?.attempts.get(1);
      assert.deepStrictEqual(attempt?.phase === 'finished' && attempt.outcome, {
        kind: 'failed',
        retryable: true,
        reason:
          "the base could not be merged: git fetch failed: fatal: couldn't find remote ref refs/heads/main",
      });
      assert.deepStrictEqual(store.currentLeases(now), []);
    });

    it('finds a merge a killed run made, and merges no second time', async () => {
      const { merge, calls } = fakeMerge();
      merge.worktree.head = async () => MERGED;
      const { driver, hand } = await brewToGreen(merge);
      assert.deepStrictEqual(hand.started, [implement, green]);
      // The found merge is checked against the base tip the engine fetches.
      assert.deepStrictEqual(calls, ['fetch main']);
      assert.deepStrictEqual(ledgerOf(driver), { base: BASE, merged: MERGED });
    });

    /** How green#1 ended. */
    const greenOutcome = (driver: Driver) => {
      const attempt = driver.state().batches.get('b1')?.steps.get('green')?.attempts.get(1);
      return attempt?.phase === 'finished' ? attempt.outcome : undefined;
    };

    for (const [moved, parents] of [
      ['a commit of its own', [FAKE_COMMIT]],
      ['a merge of another commit', ['d'.repeat(40), BASE]],
      ['a merge of three commits', [FAKE_COMMIT, BASE, 'd'.repeat(40)]],
    ] as const) {
      it(`fails the attempt retryably, recording nothing, when its HEAD moved to ${moved}`, async () => {
        const { merge, calls } = fakeMerge();
        const moved = 'e'.repeat(40);
        merge.worktree.head = async () => moved;
        merge.worktree.parents = async () => [...parents];
        const { driver, hand } = await brewToGreen(merge);
        assert.deepStrictEqual(hand.started, [implement]);
        assert.deepStrictEqual(calls, []);
        assert.equal(ledgerOf(driver), undefined);
        assert.deepStrictEqual(greenOutcome(driver), {
          kind: 'failed',
          retryable: true,
          reason: `the base could not be merged: The worktree ${greenPath} moved from ${FAKE_COMMIT} to ${moved}, which is no merge of it`,
        });
      });
    }

    it('fails the attempt for good, running no check, when the ledger holds a merge the engine does not record', async () => {
      const { merge, calls } = fakeMerge();
      const key = effectKey.encode(baseMergeKey(green));
      // Both a merge commit and conflicts: no merge the engine records.
      const result = { base: BASE, merged: MERGED, conflicts: ['a.ts'] };
      const planted: EventStore = {
        ...store,
        findEffect: (found) =>
          effectKey.encode(found) === key ? { result } : store.findEffect(found),
      };
      const { driver, hand } = await brewToGreen(merge, { store: planted });
      assert.deepStrictEqual(hand.started, [implement]);
      assert.deepStrictEqual(calls, []);
      assert.deepStrictEqual(greenOutcome(driver), {
        kind: 'failed',
        retryable: false,
        reason: 'the ledger holds a merge of the base that is not one the engine records',
      });
    });

    it('renews its leases before the merge, as before every effect (review of #438)', async () => {
      const { merge } = fakeMerge();
      const other = attemptKey.encode(plan('b2'));
      // When the merge starts: when the lease of b2's running plan expires.
      let expires: Date | undefined;
      merge.push.baseTip = async () => {
        expires = store.currentLeases(now).find((lease) => lease.attemptKey === other)?.expiresAt;
        return BASE;
      };
      const hand = handRunner();
      orderNip();
      order('b2');
      const driver = await open({
        runner: hand.runner,
        worktrees: [{ repo: 'acme/app', base: 'origin/main', manager: fakeWorktrees(), merge }],
      });
      await driver.drive();
      assert.deepStrictEqual(hand.started, [implement, plan('b2')]);
      now = at(4);
      hand.end(implement);
      await driver.drive();
      assert.deepStrictEqual(hand.started, [implement, plan('b2'), green]);
      assert.deepStrictEqual(expires, at(9));
    });

    it('names at most 50 of the files a merge conflicts in', async () => {
      const files = Array.from({ length: 51 }, (_, n) => `f${n}.ts`);
      const { merge } = fakeMerge(() => ({ kind: 'conflicts', files }));
      const { driver } = await brewToGreen(merge);
      const named = files.slice(0, 50);
      assert.deepStrictEqual(ledgerOf(driver), { base: BASE, conflicts: named });
      const lane = driver.state().batches.get('b1')?.lane;
      assert.ok(lane?.kind === 'stuck');
      assert.deepStrictEqual(lane.reason, {
        kind: 'blocked',
        stepId: 'green',
        blockerKind: 'divergence',
        summary: `conflicts with main in ${named.join(', ')}`,
      });
    });

    it("gives a hung fetch of the base up at an effect's deadline, as GitHub not reached", async () => {
      const { merge } = fakeMerge();
      // A fetch that hangs until it is aborted.
      merge.push.baseTip = (_base, signal) =>
        new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)));
      const effects = { due: () => [], target: fakeHost().target, deadlineMs: 1 };
      const { driver, hand } = await brewToGreen(merge, { effects });
      assert.deepStrictEqual(hand.started, [implement]);
      assert.equal(ledgerOf(driver), undefined);
      assert.deepStrictEqual(
        greenOutcome(driver),
        unreachableOutcome(
          'the base could not be merged: The effect ["b1","green",1,"merge_base"] took longer than its deadline of 1 ms',
        ),
      );
      assert.deepStrictEqual(store.currentLeases(now), []);
    });

    it("spends the attempt when the merge, not the fetch, outlasts an effect's deadline", async () => {
      const { merge } = fakeMerge();
      let merging = false;
      // A merge in the worktree that hangs until it is aborted: nothing of it reaches GitHub.
      merge.worktree.merge = (_path, _commit, _message, signal) => {
        merging = true;
        return new Promise((_, reject) =>
          signal?.addEventListener('abort', () => reject(signal.reason)),
        );
      };
      const effects = { due: () => [], target: fakeHost().target, deadlineMs: 1 };
      const { driver } = await brewToGreen(merge, { effects });
      assert.equal(merging, true);
      assert.deepStrictEqual(greenOutcome(driver), {
        kind: 'failed',
        retryable: true,
        reason:
          'the base could not be merged: The effect ["b1","green",1,"merge_base"] took longer than its deadline of 1 ms',
      });
    });

    describe("a conflict at the merge goes back along green's onFail route (#1223)", () => {
      const files = ['a.ts', 'b.ts'];
      const left: KeptFile[] = [
        { path: 'a.ts', status: 'both modified' },
        { path: 'b.ts', status: 'both modified' },
      ];
      const NEWER = 'f'.repeat(40);
      const implement2 = { batchId: 'b1', stepId: 'implement', attempt: 2 };
      const green2 = { batchId: 'b1', stepId: 'green', attempt: 2 };
      const implement2Path = join('work', 'acme.app', 'attempts', 'b1', 'implement', '2');
      // Nip with an onFail route from its green back to implement, once.
      const routed = {
        recipes: fakeRecipes({
          nip: fakeRecipe({
            steps: ['implement', 'green', 'open'],
            actions: { open: 'openPullRequest' },
            merges: ['green'],
            routes: { green: { failed: 'implement' } },
            maxRounds: 1,
            pullRequests: [],
          }),
        }),
      };
      /** The results of the merges in turn, the last again and again. */
      const sequence = (...results: WorktreeMerged[]) => {
        let next = 0;
        return (): WorktreeMerged => {
          const result = results[Math.min(next++, results.length - 1)];
          if (result === undefined) throw new Error('no merge result');
          return result;
        };
      };
      const failedGreen = {
        kind: 'failed',
        retryable: false,
        reason: 'the check "test" failed',
      } as const;
      const conflicts: WorktreeMerged = { kind: 'conflicts', files };
      const kept: WorktreeMerged = { kind: 'kept', files: left };
      const stuckOnConflict = (driver: Driver): void => {
        const lane = driver.state().batches.get('b1')?.lane;
        assert.ok(lane?.kind === 'stuck', JSON.stringify(lane));
        assert.deepStrictEqual(lane.reason, {
          kind: 'blocked',
          stepId: 'green',
          blockerKind: 'divergence',
          summary: 'conflicts with main in a.ts, b.ts',
        });
      };
      /** Green's conflict, and the batch's drive after it, which starts the attempt it sent back. */
      const conflicted = async (merge: BaseMerge) => {
        const brewed = await brewToGreen(merge, routed);
        await brewed.driver.drive();
        return brewed;
      };

      it('sends the batch back to implement, with the conflict at the tip green merged as the cause', async () => {
        const { merge } = fakeMerge(sequence(conflicts, kept));
        const { driver } = await conflicted(merge);
        const batch = driver.state().batches.get('b1');
        assert.equal(batch?.lane.kind, 'brewing', JSON.stringify(batch?.lane));
        assert.deepStrictEqual(ledgerOf(driver), { base: BASE, conflicts: files });
        assert.deepStrictEqual(batch?.steps.get('implement')?.attempts.get(2)?.route, {
          from: 'green',
          why: 'failed',
          cause: { kind: 'conflict', tip: BASE },
        });
      });

      it('starts the attempt it sent back with the conflict kept in progress for its brewer', async () => {
        const { merge, calls } = fakeMerge(sequence(conflicts, kept));
        const { driver, hand } = await conflicted(merge);
        assert.deepStrictEqual(hand.started, [implement, implement2]);
        assert.ok(
          calls.includes(`merge ${BASE} into ${implement2Path}: Merge main before implement, kept`),
          calls.join(', '),
        );
        assert.deepStrictEqual(
          driver.state().effects.get(effectKey.encode(baseMergeKey(implement2))),
          {
            base: BASE,
            kept: { files: left, more: 0 },
          },
        );
      });

      it('runs green again on the merged tree once the brewer committed the merge', async () => {
        const { merge, conclude } = fakeMerge(sequence(conflicts, kept));
        const { driver, hand } = await conflicted(merge);
        conclude();
        hand.end(implement2);
        await driver.drive();
        assert.deepStrictEqual(hand.started, [implement, implement2, green2]);
      });

      it('leaves the batch Stuck, naming the files, on a second conflict in the same pass', async () => {
        const { merge, leave } = fakeMerge(sequence(conflicts, kept, conflicts));
        const { driver, hand } = await conflicted(merge);
        // The brewer committed its merge, and the base moved again before green runs.
        leave(undefined);
        merge.push.isAncestor = async (commit, of) => commit === of || commit === BASE;
        merge.push.baseTip = async () => NEWER;
        hand.end(implement2);
        await driver.drive();
        assert.deepStrictEqual(hand.started, [implement, implement2]);
        stuckOnConflict(driver);
      });

      it("counts the conflict as the pass's round: a failed check of green after it ends Stuck", async () => {
        const { merge, conclude } = fakeMerge(sequence(conflicts, kept));
        const { driver, hand } = await conflicted(merge);
        conclude();
        hand.end(implement2);
        await driver.drive();
        assert.deepStrictEqual(hand.started, [implement, implement2, green2]);
        hand.end(green2, failedGreen);
        await driver.drive();
        const lane = driver.state().batches.get('b1')?.lane;
        assert.ok(lane?.kind === 'stuck', JSON.stringify(lane));
        assert.equal(lane.reason.kind, 'attempts_exhausted');
        assert.equal(lane.reason.kind === 'attempts_exhausted' ? lane.reason.stepId : '', 'green');
      });

      it("leaves the batch Stuck, naming the files, when a failed check of green used the pass's round: regression test", async () => {
        const { merge, move } = fakeMerge(sequence({ kind: 'merged', commit: MERGED }, conflicts));
        const { driver, hand } = await brewToGreen(merge, routed);
        assert.deepStrictEqual(hand.started, [implement, green]);
        hand.end(green, failedGreen);
        await driver.drive();
        assert.deepStrictEqual(hand.started, [implement, green, implement2]);
        // The routed attempt starts in a worktree of the commits before the merge.
        move(FAKE_COMMIT);
        hand.end(implement2);
        await driver.drive();
        assert.deepStrictEqual(hand.started, [implement, green, implement2]);
        stuckOnConflict(driver);
      });
    });

    describe('a failed check of green goes back to a round that merges the base at its start (#1307, ADR 0502)', () => {
      const NEWER = 'f'.repeat(40);
      const implement2 = { batchId: 'b1', stepId: 'implement', attempt: 2 };
      const implement2Path = join('work', 'acme.app', 'attempts', 'b1', 'implement', '2');
      // Nip with an onFail route from its green back to implement, once.
      const routed = {
        recipes: fakeRecipes({
          nip: fakeRecipe({
            steps: ['implement', 'green', 'open'],
            actions: { open: 'openPullRequest' },
            merges: ['green'],
            routes: { green: { failed: 'implement' } },
            maxRounds: 1,
            pullRequests: [],
          }),
        }),
      };
      const failedGreen = {
        kind: 'failed',
        retryable: false,
        reason: 'the check "test" failed',
      } as const;
      const merged: WorktreeMerged = { kind: 'merged', commit: MERGED };
      const left: KeptFile[] = [{ path: 'a.ts', status: 'both modified' }];
      /** The results of the merges in turn, the last again and again. */
      const sequence = (...results: WorktreeMerged[]) => {
        let next = 0;
        return (): WorktreeMerged => {
          const result = results[Math.min(next++, results.length - 1)];
          if (result === undefined) throw new Error('no merge result');
          return result;
        };
      };
      /** Green merged the base and its check failed; the round it sent the batch back to starts. */
      const failedOnMerged = async (merge: ReturnType<typeof fakeMerge>) => {
        const brewed = await brewToGreen(merge.merge, routed);
        assert.deepStrictEqual(brewed.hand.started, [implement, green]);
        brewed.hand.end(green, failedGreen);
        // The round starts at the task tree, which holds none of green's merge.
        merge.move(FAKE_COMMIT);
        await brewed.driver.drive();
        return brewed;
      };
      const ledgerOfRound = (driver: Driver) =>
        driver.state().effects.get(effectKey.encode(baseMergeKey(implement2)));

      it("merges the base into the worktree of the round green's failed check sent the batch back to", async () => {
        const fake = fakeMerge(sequence(merged));
        const { driver, hand } = await failedOnMerged(fake);
        assert.deepStrictEqual(hand.started, [implement, green, implement2]);
        assert.ok(
          fake.calls.includes(
            `merge ${BASE} into ${implement2Path}: Merge main before implement, kept`,
          ),
          fake.calls.join(', '),
        );
        assert.deepStrictEqual(ledgerOfRound(driver), { base: BASE, merged: MERGED });
      });

      it('keeps a conflict that merge makes in progress for the round, never aborting it', async () => {
        const fake = fakeMerge(sequence(merged, { kind: 'kept', files: left }));
        const { driver, hand } = await failedOnMerged(fake);
        assert.deepStrictEqual(hand.started, [implement, green, implement2]);
        assert.deepStrictEqual(ledgerOfRound(driver), {
          base: BASE,
          kept: { files: left, more: 0 },
        });
        const mergeAt = fake.calls.findIndex((call) => call.includes(implement2Path));
        assert.ok(mergeAt >= 0, fake.calls.join(', '));
        assert.ok(!fake.calls.slice(mergeAt).includes('abort'), fake.calls.join(', '));
      });

      it('merges the base as it is then, when main moved after green merged it', async () => {
        const fake = fakeMerge(sequence(merged));
        fake.merge.push.baseTip = async () =>
          fake.calls.some((call) => call.startsWith('merge ')) ? NEWER : BASE;
        const { driver } = await failedOnMerged(fake);
        assert.ok(
          fake.calls.includes(
            `merge ${NEWER} into ${implement2Path}: Merge main before implement, kept`,
          ),
          fake.calls.join(', '),
        );
        assert.deepStrictEqual(ledgerOfRound(driver), { base: NEWER, merged: MERGED });
      });

      it('sends a failed check back with no cause, to a batch that stays brewing: regression test', async () => {
        const fake = fakeMerge(sequence(merged));
        const { driver, hand } = await failedOnMerged(fake);
        assert.deepStrictEqual(hand.started, [implement, green, implement2]);
        const batch = driver.state().batches.get('b1');
        assert.equal(batch?.lane.kind, 'brewing', JSON.stringify(batch?.lane));
        assert.deepStrictEqual(batch?.steps.get('implement')?.attempts.get(2)?.route, {
          from: 'green',
          why: 'failed',
        });
      });

      it('starts the round a failed check of a step that does not merge the base sent back at the task tree, with no merge: regression test', async () => {
        // A red proof's shape: a step before green, whose failed check goes back to implement.
        const red = { batchId: 'b1', stepId: 'red', attempt: 1 };
        const proving = {
          recipes: fakeRecipes({
            nip: fakeRecipe({
              steps: ['implement', 'red', 'green', 'open'],
              actions: { open: 'openPullRequest' },
              merges: ['green'],
              routes: { red: { failed: 'implement' } },
              maxRounds: 1,
              pullRequests: [],
            }),
          }),
        };
        const fake = fakeMerge(sequence(merged));
        const { driver, hand } = await brewToGreen(fake.merge, proving);
        assert.deepStrictEqual(hand.started, [implement, red]);
        hand.end(red, failedGreen);
        await driver.drive();
        // The round did start, on a failed route from red, so a merge was possible at its start.
        assert.deepStrictEqual(hand.started, [implement, red, implement2]);
        assert.deepStrictEqual(
          driver.state().batches.get('b1')?.steps.get('implement')?.attempts.get(2)?.route,
          { from: 'red', why: 'failed' },
        );
        assert.deepStrictEqual(
          fake.calls.filter((call) => call.startsWith('merge ')),
          [],
          fake.calls.join(', '),
        );
        assert.equal(ledgerOfRound(driver), undefined);
      });
    });

    describe("the Gauger's round the tests guard's hand-over sent starts with a base merge when the round it was handed over from did (#1626)", () => {
      const ref = (stepId: string, attempt = 1): AttemptRef => ({ batchId: 'b1', stepId, attempt });
      const pathOf = (stepId: string, attempt: number) =>
        join('work', 'acme.app', 'attempts', 'b1', stepId, String(attempt));
      const mergeCall = (stepId: string, attempt: number) =>
        `merge ${BASE} into ${pathOf(stepId, attempt)}: Merge main before ${stepId}, kept`;
      // A test-first Nip: the Gauger proven by the red proof, the Cellarman after it, green merging
      // the base last, a failed red proof going back to the Gauger, a failed green to the Cellarman.
      const gauged = {
        recipes: fakeRecipes({
          nip: fakeRecipe({
            steps: ['gauge', 'red', 'implement', 'green', 'open'],
            actions: { open: 'openPullRequest' },
            merges: ['green'],
            proven: 'gauge',
            routes: {
              red: { failed: 'gauge' },
              implement: { findings: 'gauge' },
              green: { failed: 'implement' },
            },
            maxRounds: 1,
            pullRequests: [],
          }),
        }),
      };
      const failedCheck = {
        kind: 'failed',
        retryable: false,
        reason: 'the check "test" failed',
      } as const;
      const refused = {
        kind: 'failed',
        retryable: true,
        reason: guardRefusedOutcome.reason,
      } as const;
      const merged: WorktreeMerged = { kind: 'merged', commit: MERGED };
      const left: KeptFile[] = [{ path: 'a.ts', status: 'both modified' }];
      /** The results of the merges in turn, the last again and again. */
      const sequence = (...results: WorktreeMerged[]) => {
        let next = 0;
        return (): WorktreeMerged => {
          const result = results[Math.min(next++, results.length - 1)];
          if (result === undefined) throw new Error('no merge result');
          return result;
        };
      };
      /** Nip's batch with its first attempt, the Gauger's, running. */
      const brewing = async (fake: ReturnType<typeof fakeMerge>) => {
        const hand = handRunner();
        // Ordered through this recipe's own intake: its first step is the Gauger's.
        const gaugedIntake = createCommandLog({ store, recipes: gauged.recipes });
        gaugedIntake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now);
        const route = { kind: 'route', batchId: 'b1', recipe: 'nip', reason: 'label' } as const;
        gaugedIntake.issue({ ...route, source: 'label' }, now);
        const driver = await open({
          runner: hand.runner,
          worktrees: [
            { repo: 'acme/app', base: 'origin/main', manager: fakeWorktrees(), merge: fake.merge },
          ],
          ...gauged,
        });
        await driver.drive();
        assert.deepStrictEqual(hand.started, [ref('gauge')]);
        return { driver, hand };
      };
      type Brewing = Awaited<ReturnType<typeof brewing>>;
      /** Ends each of `ends`, a step and its ending, and drives the batch after each. */
      const run = async (
        { driver, hand }: Brewing,
        fake: ReturnType<typeof fakeMerge>,
        ...ends: [AttemptRef, Ending?][]
      ): Promise<void> => {
        for (const [attempt, ending] of ends) {
          hand.end(attempt, ending);
          // The next round starts at the task tree, which holds none of the merge before it.
          fake.move(FAKE_COMMIT);
          await driver.drive();
        }
      };
      const ledgerOfGauge = (driver: Driver, attempt: number) =>
        driver.state().effects.get(effectKey.encode(baseMergeKey(ref('gauge', attempt))));
      /** Green's failed check sent the Cellarman's round 2 back, which the tests guard refused. */
      const refusedAfterGreen = async (fake: ReturnType<typeof fakeMerge>) => {
        const batch = await brewing(fake);
        await run(
          batch,
          fake,
          [ref('gauge')],
          [ref('red')],
          [ref('implement')],
          [ref('green'), failedCheck],
          [ref('implement', 2), refused],
        );
        return batch;
      };
      const started = (hand: Brewing['hand']) =>
        hand.started.map((each) => attemptKey.encode(each));
      const startedAfterGreen = [
        ref('gauge'),
        ref('red'),
        ref('implement'),
        ref('green'),
        ref('implement', 2),
        ref('gauge', 2),
      ].map((each) => attemptKey.encode(each));

      it("merges the base into the worktree of the Gauger's round, as the Cellarman's round before it did", async () => {
        const fake = fakeMerge(sequence(merged));
        const { driver, hand } = await refusedAfterGreen(fake);
        assert.deepStrictEqual(started(hand), startedAfterGreen);
        assert.ok(fake.calls.includes(mergeCall('gauge', 2)), fake.calls.join(', '));
        assert.deepStrictEqual(ledgerOfGauge(driver, 2), { base: BASE, merged: MERGED });
      });

      it('keeps a conflict that merge makes in progress for the Gauger, never aborting it', async () => {
        // Green's merge, the Cellarman's round after it, then the Gauger's round.
        const fake = fakeMerge(sequence(merged, merged, { kind: 'kept', files: left }));
        const { driver, hand } = await refusedAfterGreen(fake);
        assert.deepStrictEqual(started(hand), startedAfterGreen);
        assert.deepStrictEqual(ledgerOfGauge(driver, 2), {
          base: BASE,
          kept: { files: left, more: 0 },
        });
        const mergeAt = fake.calls.indexOf(mergeCall('gauge', 2));
        assert.ok(mergeAt >= 0, fake.calls.join(', '));
        assert.ok(!fake.calls.slice(mergeAt).includes('abort'), fake.calls.join(', '));
      });

      it("merges the base again at the start of a retry of the Gauger's round", async () => {
        const fake = fakeMerge(sequence(merged));
        const batch = await refusedAfterGreen(fake);
        const crashed = { kind: 'failed', retryable: true, reason: 'claude crashed' } as const;
        await run(batch, fake, [ref('gauge', 2), crashed]);
        assert.deepStrictEqual(started(batch.hand), [
          ...startedAfterGreen,
          attemptKey.encode(ref('gauge', 3)),
        ]);
        assert.ok(fake.calls.includes(mergeCall('gauge', 3)), fake.calls.join(', '));
        assert.deepStrictEqual(ledgerOfGauge(batch.driver, 3), { base: BASE, merged: MERGED });
      });

      it("starts the Gauger's round a failed red proof sent back at the task tree, with no merge: regression test", async () => {
        const fake = fakeMerge(sequence(merged));
        const batch = await brewing(fake);
        await run(batch, fake, [ref('gauge')], [ref('red'), failedCheck]);
        assert.deepStrictEqual(started(batch.hand), [
          ...['gauge', 'red'].map((stepId) => attemptKey.encode(ref(stepId))),
          attemptKey.encode(ref('gauge', 2)),
        ]);
        assert.deepStrictEqual(
          fake.calls.filter((call) => call.startsWith('merge ')),
          [],
          fake.calls.join(', '),
        );
        assert.equal(ledgerOfGauge(batch.driver, 2), undefined);
      });

      it("starts the Gauger's round the guard's refusal of a first attempt sent at the task tree, with no merge: regression test", async () => {
        const fake = fakeMerge(sequence(merged));
        const batch = await brewing(fake);
        await run(batch, fake, [ref('gauge')], [ref('red')], [ref('implement'), refused]);
        assert.deepStrictEqual(
          started(batch.hand),
          ['gauge', 'red', 'implement']
            .map((stepId) => attemptKey.encode(ref(stepId)))
            .concat(attemptKey.encode(ref('gauge', 2))),
        );
        assert.deepStrictEqual(
          fake.calls.filter((call) => call.startsWith('merge ')),
          [],
          fake.calls.join(', '),
        );
        assert.equal(ledgerOfGauge(batch.driver, 2), undefined);
      });
    });

    describe('at the start of a fix the merged tree sent back (ADR 0226)', () => {
      const PULL = 'https://github.com/acme/app/pull/3';
      const HEAD = 'd'.repeat(40);
      const TIP = 'e'.repeat(40);
      const later = '2026-10-15T13:00:00.000Z';
      const fix = { batchId: 'b1', stepId: 'implement', attempt: 2 };
      const fixPath = join('work', 'acme.app', 'attempts', 'b1', 'implement', '2');
      const append = (event: Event): void => {
        store.withTransaction((tx) => tx.append(event));
      };
      const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
        const decision = intake.issue(command, now);
        assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
      };
      /** Nip's batch on tap with its pull request, sent back to implement for `cause`. */
      const sentBack = (cause?: 'merged_check' | 'conflict'): void => {
        orderNip();
        for (const stepId of ['implement', 'green', 'open']) {
          const ref = { batchId: 'b1', stepId, attempt: 1 };
          accept({
            kind: 'record',
            event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
          });
          if (stepId === 'open') {
            const push = { branch: 'foedrum/b1/acme.app', commit: HEAD, from: 'start' };
            for (const [effect, result] of [
              ['push', push],
              ['pull_request', PULL],
            ] as const) {
              const key = effectKey.encode({ batchId: 'b1', effect });
              accept({ kind: 'record', event: eventBuilders['effect.applied']({ key, result }) });
            }
          }
          accept({ kind: 'finish', ...ref, ending: succeeded });
        }
        assert.equal(intake.state().batches.get('b1')?.lane.kind, 'on_tap');
        append(
          eventBuilders['step.scheduled']({
            ...fix,
            deadlineAt: later,
            route: {
              from: 'open',
              why: 'pull_request',
              pullRequest: PULL,
              head: HEAD,
              ...(cause === undefined ? {} : { cause, tip: TIP }),
            },
          }),
        );
      };
      const drive = async (merge: BaseMerge, more: Partial<DriverOptions> = {}) => {
        const hand = handRunner();
        const driver = await open({
          runner: hand.runner,
          worktrees: [{ repo: 'acme/app', base: 'origin/main', manager: fakeWorktrees(), merge }],
          ...more,
        });
        await driver.drive();
        return { driver, hand };
      };
      const fixLedger = (driver: Driver, ref: AttemptRef = fix) =>
        driver.state().effects.get(effectKey.encode(baseMergeKey(ref)));

      it('merges the base into the worktree of the fix before its brewer runs, through the ledger', async () => {
        sentBack('merged_check');
        const { merge, calls } = fakeMerge();
        const { driver, hand } = await drive(merge);
        assert.deepStrictEqual(hand.started, [fix]);
        // A merge in progress is kept, never aborted.
        assert.deepStrictEqual(calls, [
          'fetch main',
          `merge ${BASE} into ${fixPath}: Merge main before implement, kept`,
        ]);
        assert.deepStrictEqual(fixLedger(driver), { base: BASE, merged: MERGED });
      });

      it('finds the merge a killed run made, and merges no second time', async () => {
        sentBack('merged_check');
        const { merge, calls } = fakeMerge();
        merge.worktree.head = async () => MERGED;
        const { driver, hand } = await drive(merge);
        assert.deepStrictEqual(hand.started, [fix]);
        // The found merge is checked against the base tip the engine fetches.
        assert.deepStrictEqual(calls, ['fetch main']);
        assert.deepStrictEqual(fixLedger(driver), { base: BASE, merged: MERGED });
      });

      it('merges again at the start of a retry of the fix', async () => {
        sentBack('merged_check');
        const { merge, calls } = fakeMerge();
        append(eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...fix }));
        const reason = 'the brewer broke';
        const outcome = { kind: 'failed', retryable: true, reason } as const;
        append(eventBuilders['step.finished']({ at: '2026-10-15T12:00:00.000Z', ...fix, outcome }));
        append(
          eventBuilders['step.scheduled']({ ...fix, attempt: 3, deadlineAt: later, retry: true }),
        );
        const { driver, hand } = await drive(merge);
        const retry = { ...fix, attempt: 3 };
        assert.deepStrictEqual(hand.started, [retry]);
        assert.equal(calls.filter((call) => call.startsWith('merge ')).length, 1);
        assert.deepStrictEqual(fixLedger(driver, retry), { base: BASE, merged: MERGED });
      });

      it('merges again at the start of an answered fix that starts fresh', async () => {
        sentBack('merged_check');
        const { merge, calls } = fakeMerge();
        // The fix asked a question and recorded no session to resume: its answer starts fresh.
        append(eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...fix }));
        const question = {
          q: 'Keep the v1 endpoint?',
          options: ['keep', 'remove'],
          recommended: 'keep',
          whyBlocking: 'Removing it breaks the mobile app',
        };
        const outcome = { kind: 'needs_input' as const, questions: [question] };
        append(eventBuilders['step.finished']({ at: '2026-10-15T12:00:00.000Z', ...fix, outcome }));
        append(
          eventBuilders['step.scheduled']({
            ...fix,
            attempt: 3,
            deadlineAt: later,
            answered: true,
          }),
        );
        const { driver, hand } = await drive(merge);
        const answered = { ...fix, attempt: 3 };
        assert.deepStrictEqual(hand.started, [answered]);
        assert.equal(calls.filter((call) => call.startsWith('merge ')).length, 1);
        assert.deepStrictEqual(fixLedger(driver, answered), { base: BASE, merged: MERGED });
      });

      it('merges nothing at the start of a fix the head checks sent back', async () => {
        sentBack();
        const { merge, calls } = fakeMerge();
        const { driver, hand } = await drive(merge);
        assert.deepStrictEqual(hand.started, [fix]);
        assert.deepStrictEqual(calls, []);
        assert.equal(fixLedger(driver), undefined);
      });

      describe('a conflict at the start merge is kept for the brewer (ADR 0244)', () => {
        const files: KeptFile[] = [
          { path: 'src/a.ts', status: 'both modified' },
          { path: 'logo.png', status: 'both modified', unmarked: true },
          { path: 'old.ts', status: 'deleted by them', unmarked: true },
        ];
        const kept = (): WorktreeMerged => ({ kind: 'kept', files: [...files] });
        const keptRecord = { base: BASE, kept: { files: [...files], more: 0 } };
        const finishOf = (driver: Driver, ref: AttemptRef = fix) =>
          driver.state().batches.get('b1')?.steps.get(ref.stepId)?.attempts.get(ref.attempt);

        for (const cause of ['conflict', 'merged_check'] as const) {
          it(`leaves the conflict in progress and runs the brewer, sent back for ${cause}`, async () => {
            sentBack(cause);
            const { merge, calls } = fakeMerge(kept);
            const { driver, hand } = await drive(merge);
            assert.deepStrictEqual(hand.started, [fix]);
            assert.ok(!calls.includes('abort'), calls.join(', '));
            assert.deepStrictEqual(fixLedger(driver), keptRecord);
          });
        }

        it('finds a merge a killed run left in progress and keeps it, merging no second time', async () => {
          sentBack('conflict');
          const { merge, calls, leave } = fakeMerge();
          leave({ tip: BASE, files: files.slice(0, 1) });
          const { driver, hand } = await drive(merge);
          assert.deepStrictEqual(hand.started, [fix]);
          // The found merge is checked against the base tip the engine fetches.
          assert.deepStrictEqual(calls, ['fetch main']);
          assert.deepStrictEqual(fixLedger(driver), {
            base: BASE,
            kept: { files: files.slice(0, 1), more: 0 },
          });
        });

        it('fails a done retryably while the merge is in progress, naming the files', async () => {
          sentBack('conflict');
          const { merge } = fakeMerge(kept);
          const { driver, hand } = await drive(merge);
          hand.end(fix);
          await driver.drive();
          const ended = finishOf(driver);
          assert.equal(ended?.phase, 'finished');
          assert.deepStrictEqual(ended?.phase === 'finished' ? ended.outcome : undefined, {
            kind: 'failed',
            retryable: true,
            reason: `the merge of main at ${BASE} is still in progress, with src/a.ts, logo.png, old.ts unmerged: resolve each file, git add it and git commit the merge`,
          });
        });

        it('fails a done retryably when the merge was aborted', async () => {
          sentBack('conflict');
          const { merge, leave } = fakeMerge(kept);
          const { driver, hand } = await drive(merge);
          leave(undefined);
          hand.end(fix);
          await driver.drive();
          const ended = finishOf(driver);
          assert.deepStrictEqual(ended?.phase === 'finished' ? ended.outcome : undefined, {
            kind: 'failed',
            retryable: true,
            reason: `the merge of main at ${BASE} is not in the worktree's HEAD: conclude it with git commit, never abort it`,
          });
        });

        it('lets a done through once the brewer committed the merge', async () => {
          sentBack('conflict');
          const { merge, conclude } = fakeMerge(kept);
          const { driver, hand } = await drive(merge);
          assert.deepStrictEqual(fixLedger(driver), keptRecord);
          conclude();
          hand.end(fix);
          await driver.drive();
          const ended = finishOf(driver);
          assert.deepStrictEqual(ended?.phase === 'finished' ? ended.outcome : undefined, {
            kind: 'succeeded',
            output: succeeded.kind === 'succeeded' ? succeeded.output : null,
          });
        });

        it('keeps a half-resolved merge for a retry that resumes the session in its worktree', async () => {
          sentBack('conflict');
          const { merge, calls, leave } = fakeMerge(kept);
          const session = '0f8fad5b-d9cb-469f-a165-708677289500';
          // A third attempt of implement, so the fix can be retried.
          const thrice = fakeRecipe({
            steps: ['implement', 'green', 'open'],
            actions: { open: 'openPullRequest' },
            merges: ['green'],
            pullRequests: [],
            maxAttempts: 3,
          });
          const { driver, hand } = await drive(merge, {
            recipes: fakeRecipes({ nip: thrice }),
            sessionId: () => session,
            resumes: () => true,
          });
          // The brewer resolved two files before its run crashed.
          leave({ tip: BASE, files: files.slice(2) });
          const crashed = { kind: 'failed', retryable: true, reason: 'claude crashed' } as const;
          const init = {
            sessionId: session,
            model: 'claude-sonnet-5-5',
            claudeVersion: '2.1.301',
          };
          hand.end(fix, crashed, { session: init });
          await driver.drive();
          const retry = { ...fix, attempt: 3 };
          assert.deepStrictEqual(hand.started, [fix, retry]);
          const resumed = driver.state().batches.get('b1')?.steps.get('implement')?.attempts.get(3);
          assert.ok(resumed?.phase === 'started' && resumed.session?.resumes === session);
          assert.equal(calls.filter((call) => call.startsWith('merge ')).length, 1);
          assert.ok(!calls.includes('abort'), calls.join(', '));
          assert.deepStrictEqual(fixLedger(driver, retry), {
            base: BASE,
            kept: { files: files.slice(2), more: 0 },
          });
        });

        it('merges again, its conflict kept, for a resumed retry whose worktree moved past the start without the merge', async () => {
          sentBack('conflict');
          const { merge, calls, leave, move } = fakeMerge(kept);
          const session = '0f8fad5b-d9cb-469f-a165-708677289500';
          const thrice = fakeRecipe({
            steps: ['implement', 'green', 'open'],
            actions: { open: 'openPullRequest' },
            merges: ['green'],
            pullRequests: [],
            maxAttempts: 3,
          });
          const { driver, hand } = await drive(merge, {
            recipes: fakeRecipes({ nip: thrice }),
            sessionId: () => session,
            resumes: () => true,
          });
          // The worktree was recreated on its branch: the brewer's commit, no merge in progress.
          leave(undefined);
          move('f'.repeat(40));
          const crashed = { kind: 'failed', retryable: true, reason: 'claude crashed' } as const;
          const init = {
            sessionId: session,
            model: 'claude-sonnet-5-5',
            claudeVersion: '2.1.301',
          };
          hand.end(fix, crashed, { session: init });
          await driver.drive();
          const retry = { ...fix, attempt: 3 };
          assert.deepStrictEqual(hand.started, [fix, retry]);
          assert.equal(calls.filter((call) => call.startsWith('merge ')).length, 2);
          assert.deepStrictEqual(fixLedger(driver, retry), keptRecord);
        });

        it('fails a done retryably when every file is resolved but the merge is not committed', async () => {
          sentBack('conflict');
          const { merge, leave } = fakeMerge(kept);
          const { driver, hand } = await drive(merge);
          leave({ tip: BASE, files: [] });
          hand.end(fix);
          await driver.drive();
          const ended = finishOf(driver);
          assert.deepStrictEqual(ended?.phase === 'finished' ? ended.outcome : undefined, {
            kind: 'failed',
            retryable: true,
            reason: `the merge of main at ${BASE} is resolved but not committed: git commit it`,
          });
        });

        it('fails a done retryably when git cannot say whether the merge is concluded', async () => {
          sentBack('conflict');
          const { merge } = fakeMerge(kept);
          const { driver, hand } = await drive(merge);
          merge.worktree.pending = async () => {
            throw new Error('git status failed');
          };
          hand.end(fix);
          await driver.drive();
          const ended = finishOf(driver);
          assert.deepStrictEqual(ended?.phase === 'finished' ? ended.outcome : undefined, {
            kind: 'failed',
            retryable: true,
            reason: 'the merge of the base could not be read: git status failed',
          });
        });
      });
    });
  });

  describe('sessions (ADR 0116)', () => {
    const manager = () => ({
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager: fakeWorktrees() }],
    });
    const ids = () => {
      let next = 0;
      return () => `0f8fad5b-d9cb-469f-a165-70867728950${next++}`;
    };
    const recorded = <T extends 'step.started' | 'step.finished'>(type: T) =>
      store
        .eventsAfter(0)
        .flatMap(({ event }) =>
          event.type === type ? [event as Extract<Event, { type: T }>] : [],
        );
    const implement = { batchId: 'b1', stepId: 'implement', attempt: 1 };
    const claude = { version: '2.1.301', model: 'claude-sonnet-5-5' };

    it("records each brewer attempt's session in its step.started: a new id, in its worktree", async () => {
      const { runner, end } = handRunner();
      order('b1');
      const driver = await open({ runner, ...manager(), sessionId: ids() });
      await driver.drive();
      end(plan('b1'), { kind: 'failed', retryable: true, reason: 'flaky' });
      await driver.drive();
      end(plan('b1', 2));
      await driver.drive();
      assert.deepStrictEqual(
        recorded('step.started').map(({ stepId, attempt, session, worktree }) => ({
          step: `${stepId}#${attempt}`,
          session,
          path: worktree?.path,
        })),
        [
          ['plan#1', '0', join('b1', 'plan', '1')],
          ['plan#2', '1', join('b1', 'plan', '2')],
          ['implement#1', '2', join('b1', 'implement', '1')],
        ].map(([step, id, folder]) => {
          const path = join('work', 'acme.app', 'attempts', folder ?? '');
          return {
            step,
            session: {
              id: `0f8fad5b-d9cb-469f-a165-70867728950${id}`,
              agent: 'claude_sub',
              worktree: path,
            },
            path,
          };
        }),
      );
    });

    it('draws a new random session id for each attempt by default', async () => {
      const { runner, end } = handRunner();
      order('b1');
      const driver = await open({ runner, ...manager() });
      await driver.drive();
      end(plan('b1'), { kind: 'failed', retryable: true, reason: 'flaky' });
      await driver.drive();
      const ids = recorded('step.started').map(({ session }) => session?.id ?? '');
      assert.equal(ids.length, 2);
      assert.notEqual(ids[0], ids[1]);
      for (const id of ids) {
        assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      }
    });

    it('records no session for an attempt that runs no brewer, as a check step', async () => {
      const { runner, end } = handRunner();
      order('b1');
      const driver = await open({
        runner,
        ...manager(),
        sessionId: ids(),
        brews: ({ stepId }) => stepId !== 'implement',
      });
      await driver.drive();
      end(plan('b1'));
      await driver.drive();
      const [first, second] = recorded('step.started');
      assert.equal(first?.session?.id, '0f8fad5b-d9cb-469f-a165-708677289500');
      assert.equal(second?.stepId, 'implement');
      assert.equal(second?.session, undefined);
      assert.ok(second?.worktree, 'the check step still gets its worktree');
    });

    it('records the agent of the setup in the session of each brewer attempt', async () => {
      const { runner, end } = handRunner();
      order('b1');
      const driver = await open({ runner, ...manager(), sessionId: ids(), agent: 'claude_api' });
      await driver.drive();
      end(plan('b1'), { kind: 'failed', retryable: true, reason: 'flaky' });
      await driver.drive();
      end(plan('b1', 2));
      await driver.drive();
      assert.deepStrictEqual(
        recorded('step.started').map(({ stepId, attempt, session }) => [
          `${stepId}#${attempt}`,
          session?.agent,
        ]),
        [
          ['plan#1', 'claude_api'],
          ['plan#2', 'claude_api'],
          ['implement#1', 'claude_api'],
        ],
      );
    });

    it('records claude_sub, the default agent, when the driver is given none', async () => {
      const { runner } = handRunner();
      order('b1');
      const driver = await open({ runner, ...manager(), sessionId: ids() });
      await driver.drive();
      assert.equal(recorded('step.started')[0]?.session?.agent, 'claude_sub');
    });

    it('records no session, so no agent, for an attempt that runs no brewer, whatever agent it is given: regression test', async () => {
      const { runner, end } = handRunner();
      order('b1');
      const driver = await open({
        runner,
        ...manager(),
        sessionId: ids(),
        agent: 'claude_api',
        brews: ({ stepId }) => stepId !== 'implement',
      });
      await driver.drive();
      end(plan('b1'));
      await driver.drive();
      const [, second] = recorded('step.started');
      assert.equal(second?.stepId, 'implement');
      assert.equal(second?.session, undefined);
      assert.ok(second?.worktree, 'the check step still gets its worktree');
    });

    it("records the version and model claude reported on step.finished, and none when claude's init never came", async () => {
      const { runner, end } = handRunner();
      order('b1');
      const driver = await open({ runner, ...manager(), sessionId: ids() });
      await driver.drive();
      const sessionId = '0f8fad5b-d9cb-469f-a165-708677289500';
      const session = {
        sessionId,
        model: claude.model,
        claudeVersion: claude.version,
      };
      end(plan('b1'), succeeded, { session });
      await driver.drive();
      end(implement, { kind: 'failed', retryable: false, reason: 'claude was not found on PATH' });
      await driver.drive();
      const [planned, implemented] = recorded('step.finished');
      assert.deepStrictEqual(planned?.program, claude);
      assert.ok(!('session' in (planned ?? {})), 'the session id stays on step.started');
      assert.equal(implemented?.stepId, 'implement');
      assert.equal(implemented?.program, undefined);
    });

    it('records the house-yeast rules an attempt ended with on its step.finished (ADR 0169)', async () => {
      const { runner, end } = handRunner();
      order('b1');
      const driver = await open({ runner, ...manager(), sessionId: ids() });
      await driver.drive();
      const houseYeast = { selected: ['waits'], cut: ['huge'], invalid: ['house-yeast/bad.md'] };
      end(plan('b1'), succeeded, { houseYeast });
      await driver.drive();
      const [planned] = recorded('step.finished');
      assert.deepStrictEqual(planned?.houseYeast, houseYeast);
    });

    it('records the comments an attempt ended with on its step.finished (ADR 0338)', async () => {
      const { runner, end } = handRunner();
      order('b1');
      const driver = await open({ runner, ...manager(), sessionId: ids() });
      await driver.drive();
      const commentsHeard = [{ repo: 'acme/brewery', issue: 12, id: 502 }];
      end(plan('b1'), succeeded, { commentsHeard });
      await driver.drive();
      const [planned] = recorded('step.finished');
      assert.deepStrictEqual(planned?.commentsHeard, commentsHeard);
    });

    describe('the digests of what an attempt read (ADR 1192a)', () => {
      const read = {
        brewer: 'b'.repeat(64),
        inputs: [{ name: 'order', digest: 'c'.repeat(64) }],
        comments: [{ repo: 'acme/brewery', issue: 12, id: 502, digest: 'd'.repeat(64) }],
        rules: [{ id: 'waits', digest: 'e'.repeat(64) }],
      };
      /** What a runner's end holds beside its ending: the digests, as the plan gave them. */
      const ended: object = { read };
      const readsAndEnds = (batchId: string, stepId: string) =>
        types(store, batchId).filter(
          (type) => type === `attempt.read ${stepId}#1` || type === `step.finished ${stepId}#1`,
        );

      it('records them as an attempt.read event, right before the step.finished of the attempt that ended with them', async () => {
        const { runner, end } = handRunner();
        order('b1');
        const driver = await open({ runner, ...manager(), sessionId: ids() });
        await driver.drive();
        end(plan('b1'), succeeded, { ...ended });
        await driver.drive();
        assert.deepStrictEqual(readsAndEnds('b1', 'plan'), [
          'attempt.read plan#1',
          'step.finished plan#1',
        ]);
        const [recorded] = store
          .eventsAfter(0)
          .flatMap(({ event }) => (String(event.type) === 'attempt.read' ? [event] : []));
        assert.deepStrictEqual(
          recorded,
          attemptReadEvent({ ...plan('b1'), at: now.toISOString(), ...read }),
        );
      });

      it('records them whatever the ending, as for an attempt that failed', async () => {
        const { runner, end } = handRunner();
        order('b1');
        const driver = await open({ runner, ...manager(), sessionId: ids() });
        await driver.drive();
        end(plan('b1'), { kind: 'failed', retryable: true, reason: 'flaky' }, { ...ended });
        await driver.drive();
        assert.deepStrictEqual(readsAndEnds('b1', 'plan'), [
          'attempt.read plan#1',
          'step.finished plan#1',
        ]);
      });

      it('records no attempt.read for an attempt whose end holds none: regression test', async () => {
        const { runner, end } = handRunner();
        order('b1');
        const driver = await open({ runner, ...manager(), sessionId: ids() });
        await driver.drive();
        end(plan('b1'));
        await driver.drive();
        assert.deepStrictEqual(readsAndEnds('b1', 'plan'), ['step.finished plan#1']);
      });
    });

    it('records the receipt of an attempt on its step.finished (ADR 0172)', async () => {
      const { runner, end } = handRunner();
      order('b1');
      const driver = await open({ runner, ...manager(), sessionId: ids() });
      await driver.drive();
      const receipt = {
        complete: false,
        durationMs: 61_000,
        turns: 4,
        edits: 2,
        toolErrors: [{ tool: 'Read', count: 1, prefixes: [] }],
        denied: [{ tool: 'Bash', count: 2, refused: ['git push'] }],
      };
      end(plan('b1'), succeeded, { receipt });
      await driver.drive();
      const [planned] = recorded('step.finished');
      assert.deepStrictEqual(planned?.receipt, receipt);
    });

    it('records what its end handed over on its step.finished, whatever its ending (ADR 0340): regression test', async () => {
      const { runner, end } = handRunner();
      order('b1');
      const driver = await open({ runner, ...manager(), sessionId: ids() });
      await driver.drive();
      const handover = ['A lesson'];
      end(plan('b1'), { kind: 'failed', retryable: true, reason: 'it failed' }, { handover });
      await driver.drive();
      const [planned] = recorded('step.finished');
      assert.deepStrictEqual(planned?.handover, handover);
    });

    it('records no handover for an attempt whose end has none (ADR 0340): regression test', async () => {
      const { runner, end } = handRunner();
      order('b1');
      const driver = await open({ runner, ...manager(), sessionId: ids() });
      await driver.drive();
      end(plan('b1'), succeeded);
      await driver.drive();
      const [planned] = recorded('step.finished');
      assert.ok(planned !== undefined);
      assert.equal('handover' in planned, false);
    });

    it('records the ending without a receipt the event cannot hold (ADR 0172)', async () => {
      const { runner, end } = handRunner();
      order('b1');
      const driver = await open({ runner, ...manager(), sessionId: ids() });
      await driver.drive();
      const receipt = { complete: true, turns: -1, edits: 0, toolErrors: [], denied: [] };
      end(plan('b1'), succeeded, { receipt });
      await driver.drive();
      const [planned] = recorded('step.finished');
      assert.equal(planned?.outcome.kind, 'succeeded');
      assert.equal(planned?.receipt, undefined);
    });

    it('records the ending without claude when its init reported a blank version or model', async () => {
      const { runner, end } = handRunner();
      order('b1');
      const driver = await open({ runner, ...manager(), sessionId: ids() });
      await driver.drive();
      const sessionId = '0f8fad5b-d9cb-469f-a165-708677289500';
      const session = { sessionId, model: ' ', claudeVersion: '', apiKeySource: 'none' };
      end(plan('b1'), succeeded, { session });
      await driver.drive();
      const [planned] = recorded('step.finished');
      assert.equal(planned?.outcome.kind, 'succeeded');
      assert.equal(planned?.program, undefined);
    });

    // A runner that still carries the login claude named is no reason to record it, blank or not.
    for (const apiKeySource of ['', 'none', 'apiKeyHelper']) {
      it(`records the version and model alone when the session it was handed names the login ${JSON.stringify(apiKeySource)}`, async () => {
        const { runner, end } = handRunner();
        order('b1');
        const driver = await open({ runner, ...manager(), sessionId: ids() });
        await driver.drive();
        const sessionId = '0f8fad5b-d9cb-469f-a165-708677289500';
        const session = {
          sessionId,
          model: claude.model,
          claudeVersion: claude.version,
          apiKeySource,
        };
        end(plan('b1'), succeeded, { session });
        await driver.drive();
        const [planned] = recorded('step.finished');
        assert.equal(planned?.outcome.kind, 'succeeded');
        assert.deepStrictEqual(planned?.program, claude);
      });
    }
  });

  describe('resumed attempts (ADR 0117)', () => {
    const ids = () => {
      let next = 0;
      return () => `0f8fad5b-d9cb-469f-a165-70867728950${next++}`;
    };
    const first = '0f8fad5b-d9cb-469f-a165-708677289500';
    const started = () =>
      store.eventsAfter(0).flatMap(({ event }) => (event.type === 'step.started' ? [event] : []));
    const folder = (step: string, attempt: number) =>
      join('work', 'acme.app', 'attempts', 'b1', step, String(attempt));
    /** What claude reported in its init: the session it set up. */
    const inSession = (sessionId: string) => ({
      session: {
        sessionId,
        model: 'claude-sonnet-5-5',
        claudeVersion: '2.1.301',
      },
    });
    const flaky: Ending = { kind: 'failed', retryable: true, reason: 'claude crashed' };
    // The pint recipe with a third attempt of each step, so a resumed attempt can fail too.
    const thrice = fakeRecipes({
      pint: fakeRecipe({ steps: ['plan', 'implement'], maxAttempts: 3 }),
    });
    const openResuming = async (manager: FakeWorktrees, runner: BrewerRunner) =>
      open({
        runner,
        recipes: thrice,
        worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
        sessionId: ids(),
        resumes: () => true,
      });

    it('resumes the session of a retried attempt in the worktree it made, with no worktree of its own', async () => {
      const { runner, end, started: ran } = handRunner();
      const manager = fakeWorktrees();
      order('b1');
      const driver = await openResuming(manager, runner);
      await driver.drive();
      end(plan('b1'), flaky, inSession(first));
      await driver.drive();
      const resumed = started().at(-1);
      assert.equal(resumed?.attempt, 2);
      assert.deepStrictEqual(resumed.session, {
        id: first,
        agent: 'claude_sub',
        resumes: first,
        worktree: folder('plan', 1),
      });
      assert.equal(resumed.worktree, undefined);
      assert.deepStrictEqual(
        manager.calls.flatMap((call) => (call.kind === 'clean' ? [] : [[call.kind, call.ref]])),
        [
          ['create', plan('b1')],
          ['recreate', plan('b1')],
        ],
      );
      assert.deepStrictEqual(ran, [plan('b1'), plan('b1', 2)]);
    });

    it('resumes the session whose questions a human answered, in the worktree it made (#327, ADR 0118)', async () => {
      const { runner, end, started: ran } = handRunner();
      const manager = fakeWorktrees();
      order('b1');
      const driver = await openResuming(manager, runner);
      await driver.drive();
      const question = {
        q: 'Which cache?',
        options: ['sqlite', 'redis'],
        recommended: 'sqlite',
        whyBlocking: 'It sets the schema',
      };
      end(plan('b1'), { kind: 'needs_input', questions: [question] }, inSession(first));
      await driver.drive();
      const answers = [{ q: 'Which cache?', answer: 'redis' }];
      const answer = {
        kind: 'answer',
        batchId: 'b1',
        by: 'ada',
        via: 'terminal',
        answers,
      } as const;
      assert.equal(intake.issue(answer, now).kind, 'accepted');
      await driver.drive();
      const resumed = started().at(-1);
      assert.equal(resumed?.attempt, 2);
      assert.deepStrictEqual(resumed.session, {
        id: first,
        agent: 'claude_sub',
        resumes: first,
        worktree: folder('plan', 1),
      });
      assert.equal(resumed.worktree, undefined);
      assert.deepStrictEqual(ran, [plan('b1'), plan('b1', 2)]);
    });

    // An answer continues the session that asked, whatever
    // the brewer's retryMode; the retryMode decides only what a retry after a failure does.
    describe("an answer, whatever the brewer's retryMode (ADR 0486)", () => {
      const asks = {
        kind: 'needs_input' as const,
        questions: [
          {
            q: 'Which cache?',
            options: ['sqlite', 'redis'],
            recommended: 'sqlite',
            whyBlocking: 'It sets the schema',
          },
        ],
      };
      const answers = [{ q: 'Which cache?', answer: 'redis' }];
      const answer = {
        kind: 'answer',
        batchId: 'b1',
        by: 'ada',
        via: 'terminal',
        answers,
      } as const;
      /** The driver of a brewer with retryMode fresh: its `resumes` says no to every attempt. */
      const openFreshBrewer = async (manager: FakeWorktrees, runner: BrewerRunner) =>
        open({
          runner,
          recipes: thrice,
          worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
          sessionId: ids(),
          resumes: () => false,
        });

      it('resumes the session that asked, in the worktree it made with its commits, for a brewer that starts retries fresh', async () => {
        const { runner, end, started: ran } = handRunner();
        const manager = fakeWorktrees();
        order('b1');
        const driver = await openFreshBrewer(manager, runner);
        await driver.drive();
        end(plan('b1'), asks, inSession(first));
        await driver.drive();
        assert.equal(intake.issue(answer, now).kind, 'accepted');
        await driver.drive();
        const resumed = started().at(-1);
        assert.equal(resumed?.attempt, 2);
        assert.deepStrictEqual(resumed.session, {
          id: first,
          agent: 'claude_sub',
          resumes: first,
          worktree: folder('plan', 1),
        });
        assert.equal(resumed.worktree, undefined);
        // The asking run's worktree comes back at its commit; no second one is made from the task tree.
        assert.deepStrictEqual(
          manager.calls.flatMap((call) => (call.kind === 'clean' ? [] : [[call.kind, call.ref]])),
          [
            ['create', plan('b1')],
            ['recreate', plan('b1')],
          ],
        );
        assert.deepStrictEqual(ran, [plan('b1'), plan('b1', 2)]);
      });

      it('starts the answered attempt fresh, saying why, when the worktree of the session that asked cannot be recreated', async () => {
        const { runner, end } = handRunner();
        const manager = fakeWorktrees({ refuseRecreate: () => 'The commit is no commit in clone' });
        order('b1');
        const driver = await openFreshBrewer(manager, runner);
        await driver.drive();
        end(plan('b1'), asks, inSession(first));
        await driver.drive();
        assert.equal(intake.issue(answer, now).kind, 'accepted');
        await driver.drive();
        const fresh = started().at(-1);
        assert.equal(fresh?.attempt, 2);
        assert.deepStrictEqual(fresh.session, {
          id: '0f8fad5b-d9cb-469f-a165-708677289501',
          agent: 'claude_sub',
          worktree: folder('plan', 2),
          fallback:
            'the worktree of plan#1 could not be recreated: The commit is no commit in clone',
        });
        assert.equal(fresh.worktree?.path, folder('plan', 2));
      });

      it('starts the answered attempt fresh, saying why, when the attempt that asked has no session claude started', async () => {
        const { runner, end } = handRunner();
        const manager = fakeWorktrees();
        order('b1');
        const driver = await openFreshBrewer(manager, runner);
        await driver.drive();
        // claude's init never came, so there is no session to resume.
        end(plan('b1'), asks);
        await driver.drive();
        assert.equal(intake.issue(answer, now).kind, 'accepted');
        await driver.drive();
        const fresh = started().at(-1);
        assert.equal(fresh?.attempt, 2);
        assert.deepStrictEqual(fresh.session, {
          id: '0f8fad5b-d9cb-469f-a165-708677289501',
          agent: 'claude_sub',
          worktree: folder('plan', 2),
          fallback: 'plan#1 has no session claude started',
        });
        assert.ok(!manager.calls.some((call) => call.kind === 'recreate'));
      });

      it('starts the retry of an attempt that failed fresh, saying nothing, for a brewer that starts retries fresh: regression test', async () => {
        const { runner, end } = handRunner();
        const manager = fakeWorktrees();
        order('b1');
        const driver = await openFreshBrewer(manager, runner);
        await driver.drive();
        end(plan('b1'), flaky, inSession(first));
        await driver.drive();
        const fresh = started().at(-1);
        assert.equal(fresh?.attempt, 2);
        assert.deepStrictEqual(fresh.session, {
          id: '0f8fad5b-d9cb-469f-a165-708677289501',
          agent: 'claude_sub',
          worktree: folder('plan', 2),
        });
        assert.equal(fresh.worktree?.path, folder('plan', 2));
        assert.ok(!manager.calls.some((call) => call.kind === 'recreate'));
      });

      it('starts the retry of an answered attempt that failed fresh for a brewer that starts retries fresh: regression test', async () => {
        const { runner, end } = handRunner();
        const manager = fakeWorktrees();
        order('b1');
        const driver = await openFreshBrewer(manager, runner);
        await driver.drive();
        end(plan('b1'), asks, inSession(first));
        await driver.drive();
        assert.equal(intake.issue(answer, now).kind, 'accepted');
        await driver.drive();
        end(plan('b1', 2), flaky, inSession(first));
        await driver.drive();
        const fresh = started().at(-1);
        assert.equal(fresh?.attempt, 3);
        assert.equal(fresh.session?.resumes, undefined);
        assert.notEqual(fresh.session?.id, first);
        assert.equal(fresh.worktree?.path, folder('plan', 3));
      });
    });

    it('recreates the worktree at the commit its maker recorded, and records the path it gave back', async () => {
      const { runner, end } = handRunner();
      const made = 'd'.repeat(40);
      const elsewhere = join('work', 'moved');
      const manager = fakeWorktrees({ commit: made, recreateRoot: elsewhere });
      order('b1');
      const driver = await openResuming(manager, runner);
      await driver.drive();
      end(plan('b1'), flaky, inSession(first));
      await driver.drive();
      assert.deepStrictEqual(
        manager.calls.filter((call) => call.kind === 'recreate'),
        [{ kind: 'recreate', ref: plan('b1'), commit: made }],
      );
      assert.equal(started().at(-1)?.session?.worktree, join(elsewhere, 'b1', 'plan', '1'));
    });

    it('resumes the same session again, in the worktree of the attempt that made it', async () => {
      const { runner, end } = handRunner();
      const manager = fakeWorktrees();
      order('b1');
      const driver = await openResuming(manager, runner);
      await driver.drive();
      end(plan('b1'), flaky, inSession(first));
      await driver.drive();
      end(plan('b1', 2), flaky, inSession(first));
      await driver.drive();
      const third = started().at(-1);
      assert.equal(third?.attempt, 3);
      assert.deepStrictEqual(third.session, {
        id: first,
        agent: 'claude_sub',
        resumes: first,
        worktree: folder('plan', 1),
      });
      assert.deepStrictEqual(
        manager.calls.flatMap((call) => (call.kind === 'recreate' ? [call.ref] : [])),
        [plan('b1'), plan('b1')],
      );
    });

    it('starts the next step at the branch of the worktree a resumed attempt that succeeded ran in', async () => {
      const { runner, end } = handRunner();
      const manager = fakeWorktrees();
      order('b1');
      const driver = await openResuming(manager, runner);
      await driver.drive();
      end(plan('b1'), flaky, inSession(first));
      await driver.drive();
      end(plan('b1', 2), succeeded, inSession(first));
      await driver.drive();
      assert.deepStrictEqual(
        manager.calls.flatMap((call) =>
          call.kind === 'create' ? [[call.ref.stepId, call.base]] : [],
        ),
        [
          ['plan', 'origin/main'],
          ['implement', 'refs/heads/foedrum/b1/plan/1'],
        ],
      );
    });

    it('records the end of an attempt a stop killed, and its retry resumes its session (ADR 0302)', async () => {
      const { runner, started: ran } = handRunner(inSession(first));
      const manager = fakeWorktrees();
      order('b1');
      const driver = await openResuming(manager, runner);
      await driver.drive();
      const stop = { kind: 'stop', order: { issue: 1 }, by: 'octocat', via: 'terminal' } as const;
      assert.equal(intake.issue(stop, now).kind, 'accepted');
      await driver.tick();
      const finished = store
        .eventsAfter(0)
        .flatMap(({ event }) => (event.type === 'step.finished' ? [event] : []));
      assert.deepStrictEqual(
        finished.map(({ stepId, attempt, outcome, program, stopped }) => ({
          stepId,
          attempt,
          outcome,
          program,
          stopped,
        })),
        [
          {
            stepId: 'plan',
            attempt: 1,
            outcome: { kind: 'cancelled' },
            program: { version: '2.1.301', model: 'claude-sonnet-5-5' },
            stopped: true,
          },
        ],
      );
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'stuck');
      const retry = { kind: 'retry', batchId: 'b1', by: 'octocat', via: 'terminal' } as const;
      assert.equal(intake.issue(retry, now).kind, 'accepted');
      await driver.drive();
      assert.deepStrictEqual(ran, [plan('b1'), plan('b1', 2)]);
      assert.equal(started().at(-1)?.session?.resumes, first);
    });

    it('starts a resumed attempt only once the lease of the attempt before it is gone (ADR 0055)', async () => {
      const { runner, end, started: ran } = handRunner();
      const manager = fakeWorktrees();
      order('b1');
      const driver = await openResuming(manager, runner);
      await driver.drive();
      end(plan('b1'), { kind: 'failed', retryable: false, reason: 'no' }, inSession(first));
      await driver.drive();
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'stuck');
      // An engineer's `foedrum resume` holds plan#1's lease while its session runs.
      const key = attemptKey.encode(plan('b1'));
      store.withTransaction((tx) =>
        tx.putLease({ attemptKey: key, owner: 'resume-4242', expiresAt: at(30) }),
      );
      const retry = { kind: 'retry', batchId: 'b1', by: 'octocat', via: 'terminal' } as const;
      assert.equal(intake.issue(retry, now).kind, 'accepted');
      await driver.drive();
      assert.deepStrictEqual(ran, [plan('b1')], 'plan#2 waits for the lease');
      assert.ok(!manager.calls.some((call) => call.kind === 'recreate'));
      store.withTransaction((tx) => tx.releaseLease(key));
      await driver.drive();
      assert.deepStrictEqual(ran, [plan('b1'), plan('b1', 2)]);
      assert.equal(started().at(-1)?.session?.resumes, first);
    });

    describe('a takeover that resumes a step (ADR 0127)', () => {
      /** plan#1 runs in the Cellar's session `first`, and `resume-1` takes the batch over. */
      const takenOver = async (resumes?: string) => {
        const cellar = handRunner(inSession(first));
        const manager = fakeWorktrees();
        order('b1');
        const driver = await openResuming(manager, cellar.runner);
        await driver.drive();
        const request = { batchId: 'b1', owner: 'resume-1', by: 'ann', via: 'terminal' } as const;
        const handover = { ...request, now, leaseMs: 5 * minute };
        const decision = takeOver(
          intake,
          resumes === undefined ? handover : { ...handover, resumes },
        );
        assert.equal(decision.kind, 'accepted');
        await driver.tick();
        return { cellar, manager, driver };
      };

      it('records the step it resumes on the handover', async () => {
        await takenOver('plan');
        const [handed] = store
          .eventsAfter(0)
          .flatMap(({ event }) => (event.type === 'batch.taken_over' ? [event] : []));
        assert.equal(handed?.resumes, 'plan');
        const state = fold(store.eventsAfter(0).map(({ event }) => event));
        assert.equal(state.batches.get('b1')?.takeover?.resumes, 'plan');
      });

      it('stops the run the driver that lost the batch has of that step, which records it cancelled and schedules a retry', async () => {
        const { cellar } = await takenOver('plan');
        assert.deepStrictEqual(cellar.stopped, [attemptKey.encode(plan('b1'))]);
        assert.deepStrictEqual(types(store, 'b1').slice(-3), [
          'batch.taken_over',
          'step.finished plan#1',
          'step.scheduled plan#2',
        ]);
        assert.deepStrictEqual(store.currentLeases(now), [], 'plan#1 let its lease go');
      });

      it('lets the new holder resume the session of the stopped run in the worktree it made', async () => {
        const { manager } = await takenOver('plan');
        const resumer = handRunner();
        await open({
          owner: 'resume-1',
          runner: resumer.runner,
          recipes: thrice,
          worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
          sessionId: ids(),
          takes: (batchId) => batchId === 'b1',
          resumes: () => true,
        }).then((driver) => driver.drive());
        assert.deepStrictEqual(resumer.started, [plan('b1', 2)]);
        assert.deepStrictEqual(started().at(-1)?.session, {
          id: first,
          agent: 'claude_sub',
          resumes: first,
          worktree: folder('plan', 1),
        });
      });

      for (const resumes of [undefined, 'implement']) {
        it(`stops nothing on a takeover that resumes ${resumes ?? 'no step'}`, async () => {
          const { cellar } = await takenOver(resumes);
          assert.deepStrictEqual(cellar.stopped, []);
        });
      }

      it('stops none of its own later runs of the step once it holds the batch again', async () => {
        const { cellar, driver } = await takenOver('plan');
        // resume let the batch go; the Cellar takes it at its next pass and starts plan#2.
        store.withTransaction((tx) => tx.releaseBatchLease('b1'));
        await driver.drive();
        assert.deepStrictEqual(cellar.started, [plan('b1'), plan('b1', 2)]);
        await driver.tick();
        assert.deepStrictEqual(cellar.stopped, [attemptKey.encode(plan('b1'))]);
      });

      it('stops nothing on a takeover from another owner', async () => {
        const cellar = handRunner(inSession(first));
        order('b1');
        const driver = await openResuming(fakeWorktrees(), cellar.runner);
        await driver.drive();
        const handover = {
          kind: 'take_over',
          batchId: 'b1',
          by: 'ann',
          via: 'terminal',
          from: 'session-7',
          to: 'resume-1',
          until: at(5).toISOString(),
          resumes: 'plan',
        } as const;
        assert.equal(intake.issue(handover, now).kind, 'accepted');
        holdFor('resume-1', 'b1');
        await driver.tick();
        assert.deepStrictEqual(cellar.stopped, []);
      });

      it('stops nothing once the owner the takeover gave the batch to no longer holds it', async () => {
        const cellar = handRunner(inSession(first));
        order('b1');
        const driver = await openResuming(fakeWorktrees(), cellar.runner);
        await driver.drive();
        const request = { batchId: 'b1', owner: 'resume-1', by: 'ann', via: 'terminal' } as const;
        const handover = { ...request, now, leaseMs: 5 * minute, resumes: 'plan' };
        assert.equal(takeOver(intake, handover).kind, 'accepted');
        // resume-1 let the batch go, and another driver holds it: nobody resumes plan now.
        holdFor('session-7', 'b1');
        await driver.tick();
        assert.deepStrictEqual(cellar.stopped, []);
      });
    });

    it('starts fresh, saying why, when the attempt before it has no session claude started', async () => {
      const { runner, end } = handRunner();
      const manager = fakeWorktrees();
      order('b1');
      const driver = await openResuming(manager, runner);
      await driver.drive();
      // claude's init never came: lost, or ended before it.
      end(plan('b1'), flaky);
      await driver.drive();
      const fresh = started().at(-1);
      assert.deepStrictEqual(fresh?.session, {
        id: '0f8fad5b-d9cb-469f-a165-708677289501',
        agent: 'claude_sub',
        worktree: folder('plan', 2),
        fallback: 'plan#1 has no session claude started',
      });
      assert.equal(fresh.worktree?.path, folder('plan', 2));
      assert.ok(!manager.calls.some((call) => call.kind === 'recreate'));
    });

    it('starts fresh after a resumed attempt that found no session to resume', async () => {
      const { runner, end } = handRunner();
      const manager = fakeWorktrees();
      order('b1');
      const driver = await openResuming(manager, runner);
      await driver.drive();
      end(plan('b1'), flaky, inSession(first));
      await driver.drive();
      // The runner's ending when claude ends before its init while it resumes.
      const reason = 'claude could not resume the session: No conversation found';
      end(plan('b1', 2), { kind: 'failed', retryable: true, reason });
      await driver.drive();
      const fresh = started().at(-1);
      assert.equal(fresh?.attempt, 3);
      assert.deepStrictEqual(fresh.session, {
        id: '0f8fad5b-d9cb-469f-a165-708677289501',
        agent: 'claude_sub',
        worktree: folder('plan', 3),
        fallback: 'plan#2 has no session claude started',
      });
    });

    it('starts the attempt a route schedules fresh: its step succeeded, and that branch holds the task tree', async () => {
      const { runner, end } = handRunner();
      const manager = fakeWorktrees();
      const routing = fakeRecipes({
        pint: fakeRecipe({
          steps: ['plan', 'implement'],
          checks: ['implement'],
          routes: { implement: { failed: 'plan' } },
        }),
      });
      order('b1');
      const driver = await open({
        runner,
        recipes: routing,
        worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
        sessionId: ids(),
        resumes: () => true,
      });
      await driver.drive();
      end(plan('b1'), succeeded, inSession(first));
      await driver.drive();
      const implement = { batchId: 'b1', stepId: 'implement', attempt: 1 };
      const final: Ending = { kind: 'failed', retryable: false, reason: 'tests fail' };
      end(implement, final, inSession('0f8fad5b-d9cb-469f-a165-708677289501'));
      await driver.drive();
      const routed = started().at(-1);
      assert.equal(routed?.stepId, 'plan');
      assert.equal(routed.attempt, 2);
      assert.deepStrictEqual(routed.session, {
        id: '0f8fad5b-d9cb-469f-a165-708677289502',
        agent: 'claude_sub',
        worktree: folder('plan', 2),
      });
      assert.ok(!manager.calls.some((call) => call.kind === 'recreate'));
    });

    it('starts fresh, saying why, when its worktree manager cannot recreate worktrees', async () => {
      const { runner, end } = handRunner();
      const { recreate: _, ...manager } = fakeWorktrees();
      order('b1');
      const driver = await open({
        runner,
        recipes: thrice,
        worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
        sessionId: ids(),
        resumes: () => true,
      });
      await driver.drive();
      end(plan('b1'), flaky, inSession(first));
      await driver.drive();
      const fresh = started().at(-1);
      assert.deepStrictEqual(fresh?.session, {
        id: '0f8fad5b-d9cb-469f-a165-708677289501',
        agent: 'claude_sub',
        worktree: folder('plan', 2),
        fallback: 'the worktree of plan#1 cannot be recreated here',
      });
      assert.equal(fresh.worktree?.path, folder('plan', 2));
    });

    describe('after a turn overrun (ADR 0175)', () => {
      const overran: Ending = {
        kind: 'failed',
        retryable: true,
        reason: 'budget exceeded: 81 turns, maxTurns is 80',
        overran: 'turns',
      };
      /** The driver of a brewer that starts fresh, and the limits each attempt started with. */
      const openFresh = async (manager: Omit<FakeWorktrees, 'recreate'>, runner: BrewerRunner) => {
        const given: AttemptLimits[] = [];
        const driver = await open({
          runner: {
            ...runner,
            start: (attempt) => (given.push(attempt.limits), runner.start(attempt)),
          },
          recipes: thrice,
          worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
          sessionId: ids(),
          resumes: () => false,
        });
        return { driver, given };
      };

      it('resumes the session whatever the brewer says, and tells the runner the session can be resumed', async () => {
        const { runner, end, started: ran } = handRunner();
        const manager = fakeWorktrees();
        order('b1');
        const { driver, given } = await openFresh(manager, runner);
        await driver.drive();
        end(plan('b1'), overran, inSession(first));
        await driver.drive();
        const resumed = started().at(-1);
        assert.equal(resumed?.attempt, 2);
        assert.deepStrictEqual(resumed.session, {
          id: first,
          agent: 'claude_sub',
          resumes: first,
          worktree: folder('plan', 1),
        });
        assert.deepStrictEqual(ran, [plan('b1'), plan('b1', 2)]);
        assert.deepStrictEqual(
          given.map((limits) => limits.resumable),
          [true, true],
        );
      });

      it('does not tell the runner a session can be resumed when its worktree manager cannot recreate one', async () => {
        const { runner } = handRunner();
        const { recreate: _, ...manager } = fakeWorktrees();
        order('b1');
        const { driver, given } = await openFresh(manager, runner);
        await driver.drive();
        assert.deepStrictEqual(given, [defaultLimits]);
      });

      it("fails the retry with resumeOf's why when claude started no session to resume", async () => {
        const { runner, end, started: ran } = handRunner();
        order('b1');
        const { driver } = await openFresh(fakeWorktrees(), runner);
        await driver.drive();
        end(plan('b1'), overran);
        await driver.drive();
        assert.deepStrictEqual(ran, [plan('b1')], 'no run of the retry');
        const finished = store
          .eventsAfter(0)
          .flatMap(({ event }) => (event.type === 'step.finished' ? [event] : []));
        const last = finished.at(-1);
        assert.deepStrictEqual(last?.type === 'step.finished' && last.outcome, {
          kind: 'failed',
          retryable: false,
          reason:
            'the turn budget ran out, and its session cannot be resumed: plan#1 has no session claude started',
        });
      });

      // A fresh attempt would meet the same budget.
      it('fails the retry not retryably, with why, when the session cannot be resumed', async () => {
        const { runner, end, started: ran } = handRunner();
        const manager = fakeWorktrees({ refuseRecreate: () => 'The commit is no commit in clone' });
        order('b1');
        const { driver } = await openFresh(manager, runner);
        await driver.drive();
        end(plan('b1'), overran, inSession(first));
        await driver.drive();
        assert.deepStrictEqual(ran, [plan('b1')], 'no run of the retry');
        const finished = store
          .eventsAfter(0)
          .flatMap(({ event }) => (event.type === 'step.finished' ? [event] : []));
        assert.deepStrictEqual(
          finished.at(-1),
          eventBuilders['step.finished']({
            at: '2026-10-15T12:00:00.000Z',
            ...plan('b1', 2),
            outcome: {
              kind: 'failed',
              retryable: false,
              reason:
                'the turn budget ran out, and its session cannot be resumed: the worktree of plan#1 could not be recreated: The commit is no commit in clone',
            },
          }),
        );
        const lane = fold(store.eventsAfter(0).map(({ event }) => event)).batches.get('b1')?.lane;
        assert.equal(lane?.kind, 'stuck');
      });
    });

    it('starts fresh, saying why, when the worktree of the session cannot be recreated', async () => {
      const { runner, end, started: ran } = handRunner();
      const manager = fakeWorktrees({ refuseRecreate: () => 'The commit is no commit in clone' });
      order('b1');
      const driver = await openResuming(manager, runner);
      await driver.drive();
      end(plan('b1'), flaky, inSession(first));
      await driver.drive();
      const fresh = started().at(-1);
      assert.deepStrictEqual(fresh?.session, {
        id: '0f8fad5b-d9cb-469f-a165-708677289501',
        agent: 'claude_sub',
        worktree: folder('plan', 2),
        fallback: 'the worktree of plan#1 could not be recreated: The commit is no commit in clone',
      });
      assert.equal(fresh.worktree?.path, folder('plan', 2));
      assert.deepStrictEqual(ran, [plan('b1'), plan('b1', 2)]);
    });
  });

  describe('the repository a batch writes in (ADR 0063)', () => {
    const app = fakeWorktrees({ root: 'app-attempts' });
    const web = fakeWorktrees({ root: 'web-attempts' });
    const both = () => [
      { repo: 'acme/app', base: 'origin/main', manager: app },
      { repo: 'acme/web', base: 'origin/develop', manager: web },
    ];
    beforeEach(() => {
      app.calls.length = 0;
      web.calls.length = 0;
    });
    const route = (batchId: string) =>
      intake.issue(
        { kind: 'route', batchId, recipe: 'half', reason: 'label', source: 'label' },
        now,
      );
    /** The repository and base the attempt plan#1 of `batchId` was given. */
    const given = (batchId: string) => {
      const event = store
        .eventsAfter(0)
        .map(({ event }) => event)
        .find((event) => event.type === 'step.started' && event.batchId === batchId);
      return event?.type === 'step.started' ? event.worktree?.repo : undefined;
    };
    const creates = (manager: FakeWorktrees) =>
      manager.calls.flatMap((call) => (call.kind === 'create' ? [call.base] : []));

    it("gives a claimed issue's attempt a worktree of its own repository, from its base", async () => {
      intake.issue({ kind: 'order', batchId: 'web-7', order: { issue: 7, repo: 'acme/web' } }, now);
      route('web-7');
      const driver = await open({ worktrees: both() });
      await driver.drive();
      assert.equal(given('web-7'), 'acme/web');
      assert.deepStrictEqual([creates(app), creates(web)], [[], ['origin/develop']]);
    });

    it("gives a sub-order's attempt a worktree of the sub-order's repository", async () => {
      order('b1');
      const decomposed = eventBuilders['order.decomposed']({
        batchId: 'b1',
        subOrders: [{ issue: 101, repo: 'acme/web' }],
        dependencies: [],
      });
      assert.equal(intake.issue({ kind: 'record', event: decomposed }, now).kind, 'accepted');
      const sub = {
        kind: 'order' as const,
        batchId: 'b101',
        order: { issue: 101 },
        parentBatchId: 'b1',
      };
      assert.equal(intake.issue(sub, now).kind, 'accepted');
      route('b101');
      const driver = await open({ takes: (batchId) => batchId === 'b101', worktrees: both() });
      await driver.drive();
      assert.equal(given('b101'), 'acme/web');
    });

    it('finds the repository of a claimed issue whatever case its name is in', async () => {
      const order = { issue: 7, repo: 'Acme/Web' };
      intake.issue({ kind: 'order', batchId: 'web-7', order }, now);
      route('web-7');
      const driver = await open({ worktrees: both() });
      await driver.drive();
      assert.equal(given('web-7'), 'acme/web');
    });

    it("gives a sub-order's attempt its repository, also when its batch names no parent", async () => {
      order('b1');
      const decomposed = eventBuilders['order.decomposed']({
        batchId: 'b1',
        subOrders: [{ issue: 101, repo: 'acme/web' }],
        dependencies: [],
      });
      assert.equal(intake.issue({ kind: 'record', event: decomposed }, now).kind, 'accepted');
      const sub = { kind: 'order' as const, batchId: 'b101', order: { issue: 101 } };
      assert.equal(intake.issue(sub, now).kind, 'accepted');
      route('b101');
      const driver = await open({ takes: (batchId) => batchId === 'b101', worktrees: both() });
      await driver.drive();
      assert.equal(given('b101'), 'acme/web');
    });

    it("gives a Brewery order's attempt the Brewery's only repository", async () => {
      order('b1');
      const driver = await open({ worktrees: both().slice(1) });
      await driver.drive();
      assert.equal(given('b1'), 'acme/web');
    });

    it('fails the attempt of a claimed issue whose repository the Brewery does not list', async () => {
      intake.issue({ kind: 'order', batchId: 'api-3', order: { issue: 3, repo: 'acme/api' } }, now);
      route('api-3');
      const driver = await open({ worktrees: both() });
      await driver.drive();
      const reasons = store
        .eventsAfter(0)
        .flatMap(({ event }) =>
          event.type === 'step.finished' && event.outcome.kind === 'failed'
            ? [event.outcome.reason]
            : [],
        );
      assert.equal(
        reasons[0],
        'the attempt could not get its worktree: batch api-3 writes in acme/api, which the Brewery does not list',
      );
    });

    it('cleans what goes with the worktrees too, at its start and when a batch ended', async () => {
      const { runner, end } = handRunner();
      const settings = fakeWorktrees({ root: 'attempt-settings' });
      order('b1');
      const driver = await open({ runner, worktrees: both().slice(0, 1), alsoCleans: [settings] });
      await driver.drive();
      end(plan('b1'));
      await driver.drive();
      end({ batchId: 'b1', stepId: 'implement', attempt: 1 });
      await driver.drive();
      await driver.cleaning();
      assert.deepStrictEqual(
        settings.cleans().map(({ scope }) => scope),
        [{}, { batchId: 'b1' }],
      );
    });
  });

  describe('a Brewery order in a Brewery of several repositories (ADR 0301)', () => {
    const appCommit = '1'.repeat(40);
    const webCommit = '2'.repeat(40);
    let app: FakeWorktrees;
    let web: FakeWorktrees;
    beforeEach(() => {
      app = fakeWorktrees({ root: 'app-attempts', commit: appCommit });
      web = fakeWorktrees({ root: 'web-attempts', commit: webCommit });
    });
    const both = () => [
      { repo: 'acme/app', base: 'origin/main', alias: 'app', manager: app },
      { repo: 'acme/web', base: 'origin/develop', manager: web },
    ];
    // The plan step only reads; implement writes.
    const reads = ({ stepId }: AttemptRef) => stepId === 'plan';
    const startedEvents = () =>
      store.eventsAfter(0).flatMap(({ event }) => (event.type === 'step.started' ? [event] : []));
    const orderFolder = (attempt: number) =>
      join('work', 'brewery-orders', 'b1', 'plan', String(attempt));
    const checkouts = (manager: FakeWorktrees) =>
      manager.calls.flatMap((call) =>
        call.kind === 'checkout' ? [[call.ref.attempt, call.name, call.target]] : [],
      );

    it("records a Brewery order's reading attempt in one folder, with a checkout of each repository named by its alias or its folder", async () => {
      const { runner, started } = handRunner();
      order('b1');
      const driver = await open({ runner, worktrees: both(), reads });
      await driver.drive();
      const [event] = startedEvents();
      assert.equal(event?.session?.worktree, orderFolder(1));
      assert.equal(event?.worktree, undefined);
      assert.deepStrictEqual(event?.checkouts, [
        { repo: 'acme/app', path: join(orderFolder(1), 'app'), commit: appCommit },
        { repo: 'acme/web', path: join(orderFolder(1), 'acme.web'), commit: webCommit },
      ]);
      assert.deepStrictEqual(
        [checkouts(app), checkouts(web)],
        [
          [[1, 'app', { kind: 'new', base: 'origin/main' }]],
          [[1, 'acme.web', { kind: 'new', base: 'origin/develop' }]],
        ],
      );
      assert.ok(!app.calls.some((call) => call.kind === 'create'));
      assert.deepStrictEqual(started, [plan('b1')]);
    });

    it("records the setup's agent in the session of a Brewery order's reading attempt, in checkouts", async () => {
      order('b1');
      const driver = await open({ worktrees: both(), reads, agent: 'claude_api' });
      await driver.drive();
      const [event] = startedEvents();
      assert.ok(event?.checkouts, 'the attempt runs in checkouts of every repository');
      assert.equal(event.session?.agent, 'claude_api');
    });

    it("records the setup's agent in the session a resumed Brewery order's attempt continues, in the folder of checkouts", async () => {
      const { runner, end } = handRunner();
      order('b1');
      const first = '0f8fad5b-d9cb-469f-a165-708677289500';
      const driver = await open({
        runner,
        worktrees: both(),
        reads,
        sessionId: () => first,
        resumes: () => true,
        agent: 'claude_api',
      });
      await driver.drive();
      const session = { sessionId: first, model: 'claude-sonnet-5-5', claudeVersion: '2.1.301' };
      const flaky: Ending = { kind: 'failed', retryable: true, reason: 'claude crashed' };
      end(plan('b1'), flaky, { session });
      await driver.drive();
      const resumed = startedEvents().at(-1);
      assert.equal(resumed?.attempt, 2);
      assert.equal(resumed.session?.resumes, first);
      assert.equal(resumed.session?.agent, 'claude_api');
    });

    it("the checkouts of a Brewery order's attempt are recorded and recreated at the same commits on resume", async () => {
      const { runner, end } = handRunner();
      order('b1');
      let next = 0;
      const sessionId = () => `0f8fad5b-d9cb-469f-a165-70867728950${next++}`;
      const first = '0f8fad5b-d9cb-469f-a165-708677289500';
      const driver = await open({
        runner,
        worktrees: both(),
        reads,
        sessionId,
        resumes: () => true,
      });
      await driver.drive();
      const flaky: Ending = { kind: 'failed', retryable: true, reason: 'claude crashed' };
      const session = {
        sessionId: first,
        model: 'claude-sonnet-5-5',
        claudeVersion: '2.1.301',
      };
      end(plan('b1'), flaky, { session });
      await driver.drive();
      const resumed = startedEvents().at(-1);
      assert.equal(resumed?.attempt, 2);
      assert.deepStrictEqual(resumed.session, {
        id: first,
        agent: 'claude_sub',
        resumes: first,
        worktree: orderFolder(1),
      });
      assert.equal(resumed.checkouts, undefined);
      assert.deepStrictEqual(
        [checkouts(app), checkouts(web)],
        [
          [
            [1, 'app', { kind: 'new', base: 'origin/main' }],
            [1, 'app', { kind: 'resume', commit: appCommit }],
          ],
          [
            [1, 'acme.web', { kind: 'new', base: 'origin/develop' }],
            [1, 'acme.web', { kind: 'resume', commit: webCommit }],
          ],
        ],
      );
    });

    it("recreates the checkouts of a Brewery order's attempt that asked, when a person answers, for a brewer that starts retries fresh (ADR 0486)", async () => {
      const { runner, end } = handRunner();
      order('b1');
      let next = 0;
      const sessionId = () => `0f8fad5b-d9cb-469f-a165-70867728950${next++}`;
      const first = '0f8fad5b-d9cb-469f-a165-708677289500';
      const driver = await open({
        runner,
        worktrees: both(),
        reads,
        sessionId,
        resumes: () => false,
      });
      await driver.drive();
      const question = {
        q: 'Which cache?',
        options: ['sqlite', 'redis'],
        recommended: 'sqlite',
        whyBlocking: 'It sets the schema',
      };
      const session = {
        sessionId: first,
        model: 'claude-sonnet-5-5',
        claudeVersion: '2.1.301',
      };
      end(plan('b1'), { kind: 'needs_input', questions: [question] }, { session });
      await driver.drive();
      const answers = [{ q: 'Which cache?', answer: 'redis' }];
      const answer = {
        kind: 'answer',
        batchId: 'b1',
        by: 'ada',
        via: 'terminal',
        answers,
      } as const;
      assert.equal(intake.issue(answer, now).kind, 'accepted');
      await driver.drive();
      const resumed = startedEvents().at(-1);
      assert.equal(resumed?.attempt, 2);
      assert.deepStrictEqual(resumed.session, {
        id: first,
        agent: 'claude_sub',
        resumes: first,
        worktree: orderFolder(1),
      });
      assert.equal(resumed.checkouts, undefined);
      assert.deepStrictEqual(
        [checkouts(app), checkouts(web)],
        [
          [
            [1, 'app', { kind: 'new', base: 'origin/main' }],
            [1, 'app', { kind: 'resume', commit: appCommit }],
          ],
          [
            [1, 'acme.web', { kind: 'new', base: 'origin/develop' }],
            [1, 'acme.web', { kind: 'resume', commit: webCommit }],
          ],
        ],
      );
    });

    it("plans a Brewery order of a one-repository Brewery in that repository's worktree, as before: regression test", async () => {
      order('b1');
      const driver = await open({ worktrees: both().slice(1), reads });
      await driver.drive();
      const [event] = startedEvents();
      assert.equal(event?.worktree?.repo, 'acme/web');
      assert.equal(event?.checkouts, undefined);
      assert.deepStrictEqual(
        web.calls.flatMap((call) => (call.kind === 'clean' ? [] : [call.kind])),
        ['create'],
      );
    });

    it("gives a claimed issue's and a sub-order's reading attempts their repository's worktree: regression test", async () => {
      intake.issue({ kind: 'order', batchId: 'web-7', order: { issue: 7, repo: 'acme/web' } }, now);
      order('b1');
      const decomposed = eventBuilders['order.decomposed']({
        batchId: 'b1',
        subOrders: [{ issue: 101, repo: 'acme/app' }],
        dependencies: [],
      });
      assert.equal(intake.issue({ kind: 'record', event: decomposed }, now).kind, 'accepted');
      const sub = {
        kind: 'order',
        batchId: 'b101',
        order: { issue: 101 },
        parentBatchId: 'b1',
      } as const;
      assert.equal(intake.issue(sub, now).kind, 'accepted');
      for (const batchId of ['web-7', 'b101']) {
        const route = {
          kind: 'route',
          batchId,
          recipe: 'half',
          reason: 'label',
          source: 'label',
        } as const;
        assert.equal(intake.issue(route, now).kind, 'accepted');
      }
      const driver = await open({ takes: (id) => id !== 'b1', worktrees: both(), reads });
      await driver.drive();
      const given = new Map(startedEvents().map((event) => [event.batchId, event]));
      assert.equal(given.get('web-7')?.worktree?.repo, 'acme/web');
      assert.equal(given.get('b101')?.worktree?.repo, 'acme/app');
      assert.ok(![...app.calls, ...web.calls].some((call) => call.kind === 'checkout'));
    });

    const outcomes = () =>
      store
        .eventsAfter(0)
        .flatMap(({ event }) => (event.type === 'step.finished' ? [event.outcome] : []));
    const session = { sessionId: '0f8fad5b-d9cb-469f-a165-708677289500' };
    const inSession = {
      session: {
        ...session,
        model: 'claude-sonnet-5-5',
        claudeVersion: '2.1.301',
      },
    };

    it('fails the attempt retryably when a checkout cannot be made (regression test)', async () => {
      const { runner, started } = handRunner();
      web = fakeWorktrees({ refuseCheckout: () => 'no space left on device' });
      order('b1');
      const driver = await open({ runner, worktrees: both(), reads });
      await driver.drive();
      assert.deepStrictEqual(started, []);
      assert.deepStrictEqual(outcomes()[0], {
        kind: 'failed',
        retryable: true,
        reason: 'the attempt could not get its checkouts: no space left on device',
      });
    });

    it("tells the runner a Brewery order's session can be resumed (regression test)", async () => {
      const given: AttemptLimits[] = [];
      const { runner } = handRunner();
      order('b1');
      const start: BrewerRunner['start'] = (attempt) => {
        given.push(attempt.limits);
        return runner.start(attempt);
      };
      const driver = await open({ runner: { ...runner, start }, worktrees: both(), reads });
      await driver.drive();
      assert.deepStrictEqual(
        given.map((limits) => limits.resumable),
        [true],
      );
    });

    it('starts fresh, saying why, when the checkouts of the session cannot be made again (regression test)', async () => {
      const { runner, end } = handRunner();
      web = fakeWorktrees({
        commit: webCommit,
        refuseCheckout: (_ref, target) =>
          target.kind === 'resume' ? 'the commit is gone' : undefined,
      });
      order('b1');
      const driver = await open({
        runner,
        worktrees: both(),
        reads,
        sessionId: () => session.sessionId,
        resumes: () => true,
      });
      await driver.drive();
      end(plan('b1'), { kind: 'failed', retryable: true, reason: 'claude crashed' }, inSession);
      await driver.drive();
      const fresh = startedEvents().at(-1);
      assert.equal(fresh?.attempt, 2);
      assert.equal(
        fresh.session?.fallback,
        'the worktree of plan#1 could not be recreated: the commit is gone',
      );
      assert.equal(fresh.session?.worktree, orderFolder(2));
    });

    it('fails a turn overrun for good when the checkouts of its session cannot be made again (regression test)', async () => {
      const { runner, end, started } = handRunner();
      web = fakeWorktrees({
        refuseCheckout: (_ref, target) =>
          target.kind === 'resume' ? 'the commit is gone' : undefined,
      });
      order('b1');
      const driver = await open({
        runner,
        worktrees: both(),
        reads,
        sessionId: () => session.sessionId,
      });
      await driver.drive();
      const overran: Ending = {
        kind: 'failed',
        retryable: true,
        reason: 'budget exceeded: 81 turns, maxTurns is 80',
        overran: 'turns',
      };
      end(plan('b1'), overran, inSession);
      await driver.drive();
      assert.deepStrictEqual(started, [plan('b1')]);
      assert.deepStrictEqual(outcomes().at(-1), {
        kind: 'failed',
        retryable: false,
        reason:
          'the turn budget ran out, and its session cannot be resumed: the worktree of plan#1 could not be recreated: the commit is gone',
      });
    });

    it('a writing step of a Brewery order in a Brewery of two repositories fails naming the step', async () => {
      const { runner, started } = handRunner();
      order('b1');
      const driver = await open({ runner, worktrees: both(), reads: () => false });
      await driver.drive();
      const finished = store
        .eventsAfter(0)
        .map(({ event }) => event)
        .find((event) => event.type === 'step.finished');
      assert.deepStrictEqual(finished?.type === 'step.finished' && finished.outcome, {
        kind: 'failed',
        retryable: false,
        reason:
          'step plan writes, and a Brewery order in a Brewery of 2 repositories only plans: label it recipe:mash, or file it in its repository with the intake label',
      });
      const made = (manager: FakeWorktrees) => manager.calls.filter(({ kind }) => kind !== 'clean');
      assert.deepStrictEqual([made(app), made(web), started], [[], [], []]);
    });
  });

  describe('the supervisor', () => {
    it('acts on its own and on free batches, never on one another driver holds', async () => {
      order('b1');
      order('b2');
      order('b3');
      const driver = await open({ takes: (id) => id === 'b1' });
      await driver.drive();
      holdFor('session-7', 'b3', 120);
      now = at(61);
      await driver.tick();
      const lanes = ['b1', 'b2', 'b3'].map((id) => driver.state().batches.get(id)?.lane.kind);
      assert.deepStrictEqual(lanes, ['stuck', 'stuck', 'brewing']);
    });
  });

  describe('effects', () => {
    /** b1 with a succeeded plan#1, held by `owner` when given. */
    const succeededPlan = (owner?: string) => {
      order('b1');
      const started = eventBuilders['step.started']({
        at: '2026-10-15T12:00:00.000Z',
        ...plan('b1'),
      });
      intake.issue({ kind: 'record', event: started }, now);
      intake.issue({ kind: 'finish', ...plan('b1'), ending: succeeded }, now);
      if (owner !== undefined) holdFor(owner, 'b1');
    };

    it('applies the effects of a batch it holds, once, and records them in the ledger', async () => {
      const host = fakeHost();
      succeededPlan('cellar');
      const driver = await open({ effects: { due: commentsDue, target: host.target } });
      await driver.applyEffects();
      await driver.applyEffects();
      const key = { ...plan('b1'), effect: 'comment' };
      assert.deepStrictEqual(host.applied, ['["b1","plan",1,"comment"]']);
      assert.deepStrictEqual(store.findEffect(key), {
        result: { key: '["b1","plan",1,"comment"]' },
      });
    });

    it('applies nothing of a batch another driver holds, until its lease expired', async () => {
      const host = fakeHost();
      succeededPlan('session-7');
      const driver = await open({ effects: { due: commentsDue, target: host.target } });
      await driver.applyEffects();
      assert.deepStrictEqual(host.applied, []);
      now = at(5);
      await driver.applyEffects();
      assert.deepStrictEqual(host.applied, ['["b1","plan",1,"comment"]']);
      assert.equal(batchLease('b1')?.owner, 'cellar');
    });

    it("applies nothing of a batch taken over to it before the old holder's lease ran out (ADR 0124)", async () => {
      const host = fakeHost();
      succeededPlan();
      const handover = { by: 'ada', via: 'terminal', from: 'session-7', to: 'cellar' } as const;
      const until = at(3).toISOString();
      intake.issue({ kind: 'take_over', batchId: 'b1', ...handover, until }, now);
      holdFor('cellar', 'b1');
      const driver = await open({ effects: { due: commentsDue, target: host.target } });
      now = at(2);
      await driver.applyEffects();
      assert.deepStrictEqual(host.applied, []);
      now = at(3);
      await driver.applyEffects();
      assert.deepStrictEqual(host.applied, ['["b1","plan",1,"comment"]']);
    });

    it('applies nothing of a free batch it does not take', async () => {
      const host = fakeHost();
      succeededPlan();
      const driver = await open({
        takes: () => false,
        effects: { due: commentsDue, target: host.target },
      });
      await driver.applyEffects();
      assert.deepStrictEqual(host.applied, []);
    });

    describe('deadline (#130)', () => {
      /**
       * A target whose `apply` answers only after 300 ms, long past the deadlines below, unless
       * its signal aborts first; and the signals it was handed.
       */
      const hanging = () => {
        const signals: (AbortSignal | undefined)[] = [];
        const target: EffectTarget = {
          find: async () => undefined,
          apply: (key, signal) => {
            signals.push(signal);
            return new Promise((resolve) => {
              const timer = setTimeout(() => resolve({ key }), 300);
              signal?.addEventListener('abort', () => clearTimeout(timer));
            });
          },
        };
        return { target, signals };
      };

      it('gives an effect up at its deadline, aborting it, records nothing and reports it', async () => {
        const { target, signals } = hanging();
        const notices: DriverNotice[] = [];
        succeededPlan('cellar');
        const driver = await open({
          effects: { due: commentsDue, target, deadlineMs: 20 },
          report: (notice) => notices.push(notice),
        });
        await driver.applyEffects();
        assert.equal(signals[0]?.aborted, true);
        assert.equal(store.findEffect({ ...plan('b1'), effect: 'comment' }), undefined);
        assert.deepStrictEqual(
          notices.map((notice) => notice.kind),
          ['effect_failed'],
        );
        const [failed] = notices;
        assert.match(
          failed?.kind === 'effect_failed' ? String(failed.error) : '',
          /\["b1","plan",1,"comment"\] took longer than its deadline of 20 ms/,
        );
      });

      it('gives an effect half the lease when it names no deadline', async () => {
        const { target, signals } = hanging();
        const notices: DriverNotice[] = [];
        succeededPlan('cellar');
        const driver = await open({
          leaseMs: 40,
          effects: { due: commentsDue, target },
          report: (notice) => notices.push(notice),
        });
        await driver.applyEffects();
        assert.equal(signals[0]?.aborted, true);
        assert.match(
          notices[0]?.kind === 'effect_failed' ? String(notices[0].error) : '',
          /deadline of 20 ms/,
        );
      });

      for (const deadlineMs of [minute, 2 * minute, 0, -1, 1.5]) {
        it(`refuses a deadline of ${deadlineMs} ms with a lease of 1 minute, letting its lock go`, async () => {
          const lock = fakeLock('cellar');
          await assert.rejects(
            open({
              lock: () => lock,
              leaseMs: minute,
              effects: { due: commentsDue, target: fakeHost().target, deadlineMs },
            }),
            /deadline of an effect must be a whole number of milliseconds below the lease of 60000 ms/,
          );
          assert.equal(lock.held, false);
        });
      }
    });

    it('runs one pass at a time, so no two calls apply one effect at once', async () => {
      let open_ = (): void => {};
      const gate = new Promise<void>((resolve) => {
        open_ = resolve;
      });
      const host = fakeHost();
      const slow: EffectTarget = {
        find: host.target.find,
        apply: async (key) => {
          await gate;
          return host.target.apply(key);
        },
      };
      succeededPlan('cellar');
      const driver = await open({ effects: { due: commentsDue, target: slow } });
      const both = Promise.all([driver.applyEffects(), driver.applyEffects()]);
      open_();
      await both;
      assert.deepStrictEqual(host.applied, ['["b1","plan",1,"comment"]']);
    });

    it('keeps an ended batch while an effect of it is due, and lets it go once it is applied', async () => {
      const { runner, end } = handRunner();
      const host = fakeHost();
      let down = true;
      const flaky: EffectTarget = {
        find: host.target.find,
        apply: async (key) => {
          if (down) throw new Error('the code host is down');
          return host.target.apply(key);
        },
      };
      order('b1');
      const driver = await open({ runner, effects: { due: commentsDue, target: flaky } });
      await driver.drive();
      end(plan('b1'));
      await driver.drive();
      end({ batchId: 'b1', stepId: 'implement', attempt: 1 });
      await driver.tick();
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'on_tap');
      assert.deepStrictEqual(driver.held(), ['b1']);
      assert.equal(batchLease('b1')?.owner, 'cellar');
      down = false;
      await driver.tick();
      assert.equal(host.applied.length, 2);
      assert.deepStrictEqual(driver.held(), []);
      assert.equal(batchLease('b1'), undefined);
    });

    it("leaves a batch's other effects for the next pass after one fails, and applies other batches'", async () => {
      const host = fakeHost();
      let down = true;
      const tried: string[] = [];
      const flaky: EffectTarget = {
        find: host.target.find,
        apply: async (key) => {
          tried.push(key);
          if (down && key.startsWith('["b1"')) throw new Error('the code host is down');
          return host.target.apply(key);
        },
      };
      // b1 has two succeeded steps, so two comments; b2 has one.
      for (const [batchId, issue] of [
        ['b1', 1],
        ['b2', 2],
      ] as const) {
        intake.issue({ kind: 'order', batchId, order: { issue } }, now);
        const route = {
          kind: 'route',
          batchId,
          recipe: 'pint',
          reason: 'label',
          source: 'label',
        } as const;
        intake.issue(route, now);
      }
      for (const stepId of ['plan', 'implement']) {
        const ref = { batchId: 'b1', stepId, attempt: 1 };
        intake.issue(
          {
            kind: 'record',
            event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
          },
          now,
        );
        intake.issue({ kind: 'finish', ...ref, ending: succeeded }, now);
      }
      intake.issue(
        {
          kind: 'record',
          event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...plan('b2') }),
        },
        now,
      );
      intake.issue({ kind: 'finish', ...plan('b2'), ending: succeeded }, now);
      const driver = await open({ effects: { due: commentsDue, target: flaky } });
      await driver.applyEffects();
      assert.deepStrictEqual(tried, ['["b1","plan",1,"comment"]', '["b2","plan",1,"comment"]']);
      assert.deepStrictEqual(host.applied, ['["b2","plan",1,"comment"]']);
      down = false;
      await driver.applyEffects();
      assert.deepStrictEqual(host.applied.slice(1).sort(), [
        '["b1","implement",1,"comment"]',
        '["b1","plan",1,"comment"]',
      ]);
    });

    it('reports an effect that failed, and keeps its batch held for the next pass', async () => {
      succeededPlan('cellar');
      const notices: unknown[] = [];
      const failing: EffectTarget = {
        find: async () => undefined,
        apply: async () => {
          throw new Error('the code host is down');
        },
      };
      const driver = await open({
        effects: { due: commentsDue, target: failing },
        report: (notice) => notices.push(notice),
      });
      await driver.applyEffects();
      assert.equal(notices.length, 1);
      assert.deepStrictEqual((notices[0] as { kind: string; key: EffectKey }).key, {
        ...plan('b1'),
        effect: 'comment',
      });
      assert.equal(store.findEffect({ ...plan('b1'), effect: 'comment' }), undefined);
      assert.deepStrictEqual(driver.held(), ['b1']);
    });

    describe("a batch whose effects throw while they are read, which stops no other batch's work (#867)", () => {
      /** `b1` and `b2`, each with a succeeded plan#1 and held by this driver. */
      const twoSucceeded = (): void => {
        for (const batchId of ['b1', 'b2']) {
          order(batchId);
          intake.issue(
            {
              kind: 'record',
              event: eventBuilders['step.started']({
                at: '2026-10-15T12:00:00.000Z',
                ...plan(batchId),
              }),
            },
            now,
          );
          intake.issue({ kind: 'finish', ...plan(batchId), ending: succeeded }, now);
          holdFor('cellar', batchId);
        }
      };
      /** The effects due of every batch but `broken`, whose reading throws as a recipe does. */
      const dueExcept =
        (broken: string) =>
        (state: State, batchId: string): EffectKey[] => {
          if (batchId === broken) throw new Error('Recipe pint has no step innkeep');
          return commentsDue(state, batchId);
        };
      /** A notice as text, an error as its message. */
      const told = (notice: unknown): string =>
        JSON.stringify(notice, (_key, value) => (value instanceof Error ? value.message : value));

      for (const [broken, other] of [
        ['b1', 'b2'],
        ['b2', 'b1'],
      ] as const) {
        it(`applies the effects of ${other} and reports ${broken} by name when ${broken}'s throw`, async () => {
          twoSucceeded();
          const host = fakeHost();
          const notices: unknown[] = [];
          const driver = await open({
            effects: { due: dueExcept(broken), target: host.target },
            report: (notice) => notices.push(notice),
          });
          await driver.applyEffects();
          assert.deepStrictEqual(host.applied, [`["${other}","plan",1,"comment"]`]);
          const reported = notices.map(told);
          assert.ok(
            reported.some(
              (text) => text.includes(`"${broken}"`) && text.includes('has no step innkeep'),
            ),
            reported.join('\n'),
          );
          assert.ok(
            reported.every((text) => !text.includes(`"${other}"`)),
            reported.join('\n'),
          );
        });
      }

      it('applies an effect though what it tells a live line throws, as a report that throws', async () => {
        twoSucceeded();
        const host = fakeHost();
        const driver = await open({
          effects: { due: dueExcept('b1'), target: host.target },
          report: () => {},
          doing: () => {
            throw new Error('the live line could not be drawn');
          },
        });
        await driver.applyEffects();
        assert.deepStrictEqual(host.applied, ['["b2","plan",1,"comment"]']);
      });

      it('ticks through it: the tick ends, and the other batch has its effects applied', async () => {
        twoSucceeded();
        const host = fakeHost();
        const driver = await open({
          effects: { due: dueExcept('b1'), target: host.target },
          report: () => {},
        });
        await driver.tick();
        assert.deepStrictEqual(host.applied, ['["b2","plan",1,"comment"]']);
      });

      /** `b1` and `b2` held by a driver and then ended, `b2`'s effects applied and `b1`'s throwing. */
      const twoEnded = async (due: DriverEffects['due']) => {
        twoSucceeded();
        const driver = await open({
          effects: { due, target: fakeHost().target },
          report: () => {},
        });
        await driver.tick();
        for (const batchId of ['b1', 'b2']) {
          intake.issue({ kind: 'cancel', batchId, by: 'ada', via: 'terminal' }, now);
        }
        return driver;
      };
      /** How a tick ended, as data, so a rejected one fails an assertion. */
      const ticked = (driver: Driver): Promise<string> =>
        driver.tick().then(
          () => 'ended',
          (error: unknown) => `rejected: ${String(error)}`,
        );

      it('ends the tick when an ended batch cannot be read, and lets the other ended batch go', async () => {
        const driver = await twoEnded(dueExcept('b1'));
        assert.equal(await ticked(driver), 'ended');
        assert.deepStrictEqual(driver.held(), ['b1']);
      });

      it('lets an ended batch go on a later tick, once its reading answers', async () => {
        let broken = true;
        const driver = await twoEnded((state, batchId) =>
          (broken ? dueExcept('b1') : commentsDue)(state, batchId),
        );
        assert.equal(await ticked(driver), 'ended');
        assert.deepStrictEqual(driver.held(), ['b1']);
        broken = false;
        assert.equal(await ticked(driver), 'ended');
        assert.deepStrictEqual(driver.held(), []);
      });

      it("applies a batch's effects on the next pass, once its reading answers: regression test", async () => {
        twoSucceeded();
        const host = fakeHost();
        let broken = true;
        const driver = await open({
          effects: {
            due: (state, batchId) => (broken ? dueExcept('b1') : commentsDue)(state, batchId),
            target: host.target,
          },
          report: () => {},
        });
        await driver.applyEffects();
        assert.deepStrictEqual(host.applied, ['["b2","plan",1,"comment"]']);
        broken = false;
        await driver.applyEffects();
        assert.deepStrictEqual(host.applied, [
          '["b2","plan",1,"comment"]',
          '["b1","plan",1,"comment"]',
        ]);
      });

      it('reports a batch whose throw comes after its effects, and goes on to the next: regression test', async () => {
        twoSucceeded();
        const host = fakeHost();
        const notices: unknown[] = [];
        const driver = await open({
          effects: {
            due: commentsDue,
            target: host.target,
            recorded: (_state, batchId) => {
              if (batchId === 'b1') throw new Error('Recipe pint has no step innkeep');
              return [];
            },
          },
          report: (notice) => notices.push(notice),
        });
        await driver.applyEffects();
        assert.deepStrictEqual(host.applied, [
          '["b1","plan",1,"comment"]',
          '["b2","plan",1,"comment"]',
        ]);
        const reported = notices.map(told);
        assert.ok(
          reported.some((text) => text.includes('"b1"') && text.includes('has no step innkeep')),
          reported.join('\n'),
        );
      });

      it('applies the effects of both batches in one pass when neither throws: regression test', async () => {
        twoSucceeded();
        const host = fakeHost();
        const driver = await open({ effects: { due: commentsDue, target: host.target } });
        await driver.applyEffects();
        assert.deepStrictEqual(host.applied.sort(), [
          '["b1","plan",1,"comment"]',
          '["b2","plan",1,"comment"]',
        ]);
      });

      it('asks for the due effects of a batch once in a pass that finds none, though it records after them (#1356)', async () => {
        twoSucceeded();
        const host = fakeHost();
        const asked: string[] = [];
        const recorded: string[] = [];
        const driver = await open({
          effects: {
            due: (state, batchId) => {
              asked.push(batchId);
              return commentsDue(state, batchId);
            },
            target: host.target,
            recorded: (_state, batchId) => {
              recorded.push(batchId);
              return [];
            },
          },
        });
        await driver.applyEffects();
        asked.length = 0;
        recorded.length = 0;
        await driver.applyEffects();
        assert.deepStrictEqual(asked.sort(), ['b1', 'b2']);
        assert.deepStrictEqual(recorded.sort(), ['b1', 'b2']);
      });
    });
  });

  describe('a tick that takes long', () => {
    it('keeps every lease it holds alive while it applies effects for longer than a lease', async () => {
      const { runner } = handRunner();
      order('b1');
      // b2 and b3 are on tap after a succeeded plan, so a comment each is due.
      for (const [batchId, issue] of [
        ['b2', 2],
        ['b3', 3],
      ] as const) {
        intake.issue({ kind: 'order', batchId, order: { issue } }, now);
        const route = {
          kind: 'route',
          batchId,
          recipe: 'half',
          reason: 'label',
          source: 'label',
        } as const;
        intake.issue(route, now);
        intake.issue(
          {
            kind: 'record',
            event: eventBuilders['step.started']({
              at: '2026-10-15T12:00:00.000Z',
              ...plan(batchId),
            }),
          },
          now,
        );
        intake.issue({ kind: 'finish', ...plan(batchId), ending: succeeded }, now);
      }
      const host = fakeHost();
      // Each comment takes 4 minutes: two of them outlast a 5-minute lease.
      const slow: EffectTarget = {
        find: host.target.find,
        apply: async (key) => {
          now = new Date(now.getTime() + 4 * minute);
          return host.target.apply(key);
        },
      };
      // An earlier run of this driver took b2 and b3; it drives on with them.
      store.withTransaction((tx) => {
        tx.putBatchLease({ batchId: 'b2', owner: 'cellar', expiresAt: at(5) });
        tx.putBatchLease({ batchId: 'b3', owner: 'cellar', expiresAt: at(5) });
      });
      const driver = await open({
        runner,
        takes: (id) => id === 'b1',
        effects: { due: commentsDue, target: slow },
      });
      await driver.drive();
      await driver.applyEffects();
      assert.equal(host.applied.length, 2);
      assert.deepStrictEqual(now, at(8));
      assert.equal(batchLease('b1')?.owner, 'cellar', 'its batch lease is alive');
      assert.deepStrictEqual(
        store.currentLeases(now).map((lease) => lease.attemptKey),
        [attemptKey.encode(plan('b1'))],
        'the attempt lease of the attempt it runs is alive',
      );
    });

    it('stops a run whose attempt was lost while it ran', async () => {
      const { runner, started, stopped } = handRunner();
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      // Another driver's supervisor found plan#1's lease expired and lost it.
      intake.issue({ kind: 'lose', ...plan('b1'), reason: 'the lease of cellar expired' }, now);
      await driver.tick();
      assert.deepStrictEqual(stopped, [attemptKey.encode(plan('b1'))]);
      assert.deepStrictEqual(started, [plan('b1'), plan('b1', 2)]);
    });
  });

  describe('worktrees of a batch another writer ended', () => {
    it('cleans them once a terminal command cancelled the batch', async () => {
      const { runner, end } = handRunner();
      const manager = fakeWorktrees();
      order('b1');
      const driver = await open({
        runner,
        worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
      });
      await driver.drive();
      const question = {
        q: 'Which cache?',
        options: ['sqlite', 'redis'],
        recommended: 'sqlite',
        whyBlocking: 'It sets the schema',
      };
      end(plan('b1'), { kind: 'needs_input', questions: [question] });
      await driver.drive();
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'stuck');
      intake.issue({ kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' }, now);
      await driver.tick();
      await driver.cleaning();
      assert.deepStrictEqual(
        manager.cleans().map(({ scope }) => scope),
        [{}, { batchId: 'b1' }],
      );
    });
  });

  describe('drives that overlap', () => {
    it('runs one drive at a time, so two calls start an attempt once', async () => {
      const { runner, started } = handRunner();
      order('b1');
      let open_ = (): void => {};
      const gate = new Promise<void>((resolve) => {
        open_ = resolve;
      });
      const manager = fakeWorktrees();
      const create = manager.create.bind(manager);
      manager.create = async (ref, base) => {
        await gate;
        return create(ref, base);
      };
      const driver = await open({
        runner,
        worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
      });
      // A tick's drive and a direct one, both while plan#1's worktree is being made.
      const both = Promise.all([driver.drive(), driver.drive()]);
      open_();
      await both;
      assert.equal(manager.calls.filter((call) => call.kind === 'create').length, 1);
      assert.deepStrictEqual(started, [plan('b1')]);
      assert.deepStrictEqual(
        types(store, 'b1').filter((type) => type.startsWith('step.')),
        ['step.scheduled plan#1', 'step.started plan#1'],
      );
    });
  });

  describe('a run whose end rejects (#130)', () => {
    const outcomeOf = (driver: Driver, ref: AttemptRef) => {
      const attempt = driver.state().batches.get(ref.batchId)?.steps.get(ref.stepId);
      const found = attempt?.attempts.get(ref.attempt);
      return found?.phase === 'finished' ? found.outcome : undefined;
    };

    it('blocks the attempt on its environment, lets its lease go and reports it, while the other runs end', async () => {
      const { runner, started, reject, end } = handRunner();
      const notices: DriverNotice[] = [];
      order('b1');
      order('b2');
      const driver = await open({ runner, report: (notice) => notices.push(notice) });
      await driver.drive();
      const broken = new Error('the stream reader broke');
      reject(plan('b1'), broken);
      end(plan('b2'));
      await assert.doesNotReject(driver.drive());
      assert.deepStrictEqual(outcomeOf(driver, plan('b1')), {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (environment): the stream reader broke',
      });
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'stuck');
      assert.deepStrictEqual(
        notices.filter((notice) => notice.kind === 'run_failed'),
        [{ kind: 'run_failed', ref: plan('b1'), error: broken }],
      );
      // b2 went on: its plan#1 is recorded, and its implement#1 started.
      assert.equal(outcomeOf(driver, plan('b2'))?.kind, 'succeeded');
      assert.deepStrictEqual(started.at(-1), { batchId: 'b2', stepId: 'implement', attempt: 1 });
      // The runner still reports b1's plan#1 after its stop, but its lease went, and the tick
      // renews none of it.
      const b1 = attemptKey.encode(plan('b1'));
      assert.ok(!store.currentLeases(now).some((lease) => lease.attemptKey === b1));
      now = at(4);
      await driver.tick();
      assert.ok(!store.currentLeases(now).some((lease) => lease.attemptKey === b1));
    });

    it('lets its lease go when its finish is refused', async () => {
      const { runner, reject } = handRunner();
      const notices: DriverNotice[] = [];
      order('b1');
      const driver = await open({ runner, report: (notice) => notices.push(notice) });
      await driver.drive();
      intake.issue({ kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' }, now);
      reject(plan('b1'), new Error('gone'));
      await assert.doesNotReject(driver.drive());
      assert.deepStrictEqual(store.currentLeases(now), []);
      assert.deepStrictEqual(
        notices.map((notice) => notice.kind),
        ['refused', 'run_failed'],
      );
    });

    it('names something that is no Error by its text', async () => {
      const { runner } = handRunner();
      let fail: (reason: unknown) => void = () => {};
      order('b1');
      const driver = await open({
        runner: {
          ...runner,
          start: () => ({
            ended: new Promise<AttemptEnd>((_, rejectWith) => {
              fail = rejectWith;
            }),
            stop: () => {},
          }),
        },
      });
      await driver.drive();
      fail('a string');
      await assert.doesNotReject(driver.drive());
      assert.deepStrictEqual(outcomeOf(driver, plan('b1')), {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (environment): a string',
      });
    });

    /** Orders b1, starts it, rejects its end with `error`, and drives on. */
    const rejectWith = async (error: Error) => {
      const hand = handRunner();
      order('b1');
      const driver = await open({ runner: hand.runner });
      await driver.drive();
      hand.reject(plan('b1'), error);
      await assert.doesNotReject(driver.drive());
      return { driver, stopped: hand.stopped };
    };

    it('keeps the first line of the message, at most 120 characters, since the runner may quote what it read', async () => {
      const { driver } = await rejectWith(
        new Error(`${'x'.repeat(300)}\nthe rest of a stderr tail`),
      );
      assert.deepStrictEqual(outcomeOf(driver, plan('b1')), {
        kind: 'failed',
        retryable: false,
        reason: `blocked (environment): ${'x'.repeat(120)}`,
      });
    });

    it('reads the whole first line before it cuts it', async () => {
      // Built at run time, so no scanner takes this file for one that holds a key.
      const long = ['ghp', 'A1b2'.repeat(9)].join('_');
      const { driver } = await rejectWith(new Error(`${'x '.repeat(50)}${long}`));
      assert.deepStrictEqual(outcomeOf(driver, plan('b1')), {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (environment): the failure reads like a secret, so its text is left out',
      });
    });

    it('keeps a first line that names the commits git was asked about', async () => {
      const hand = handRunner();
      order('b1');
      const driver = await open({
        runner: hand.runner,
        worktrees: [{ repo: 'acme/app', base: 'origin/main', manager: fakeWorktrees() }],
      });
      await driver.drive();
      // The batch started at the first; no event names the second.
      hand.reject(
        plan('b1'),
        new Error(`no change: git diff ${FAKE_COMMIT} ${'b1'.repeat(20)} exited with code 128`),
      );
      await assert.doesNotReject(driver.drive());
      const outcome = outcomeOf(driver, plan('b1'));
      assert.ok(outcome?.kind === 'failed');
      assert.equal(
        outcome.reason,
        `blocked (environment): no change: git diff ${FAKE_COMMIT} [a 40-character id] exited with code 128`,
      );
    });

    it('takes a value given as a credential for no commit', async () => {
      const { driver } = await rejectWith(new Error(`token=${'b1'.repeat(20)}`));
      const outcome = outcomeOf(driver, plan('b1'));
      assert.ok(outcome?.kind === 'failed');
      assert.match(outcome.reason, /its text is left out$/);
    });

    it('reads the line again once its ids are replaced', async () => {
      const made = `${'aB3dE5gH7jK9mN1pQ3sT5vW7yZ'}/${'b1'.repeat(20)}`;
      const { driver } = await rejectWith(new Error(`git said ${made}`));
      const outcome = outcomeOf(driver, plan('b1'));
      assert.ok(outcome?.kind === 'failed');
      assert.match(outcome.reason, /its text is left out$/);
    });

    it('reads an id joined to other characters with them, though the batch knows it', async () => {
      const made = `${'aB3dE5gH7jK9mN1pQ3sT5vW7yZ'}/${FAKE_COMMIT}`;
      const { driver } = await rejectWith(new Error(`git said ${made}`));
      const outcome = outcomeOf(driver, plan('b1'));
      assert.ok(outcome?.kind === 'failed');
      assert.match(outcome.reason, /its text is left out$/);
    });

    it('names a rejection with no message by a fixed text, so its finish is recorded', async () => {
      const { driver } = await rejectWith(new Error(' '));
      assert.deepStrictEqual(outcomeOf(driver, plan('b1')), {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (environment): the brewer runner failed without a message',
      });
    });

    /** Opens a driver on a run that rejects with `error` and whose `stop` is `stop`, and drives on. */
    const brokenRun = async (error: unknown, stop: () => void) => {
      const notices: DriverNotice[] = [];
      let fail: (reason: unknown) => void = () => {};
      order('b1');
      const driver = await open({
        report: (notice) => notices.push(notice),
        runner: {
          ...handRunner().runner,
          start: () => ({
            ended: new Promise<AttemptEnd>((_, rejectWith) => {
              fail = rejectWith;
            }),
            stop,
          }),
        },
      });
      await driver.drive();
      fail(error);
      await assert.doesNotReject(driver.drive());
      assert.deepStrictEqual(store.currentLeases(now), []);
      assert.deepStrictEqual(
        notices.filter((notice) => notice.kind === 'run_failed'),
        [{ kind: 'run_failed', ref: plan('b1'), error }],
      );
      return driver;
    };

    it('records the end when the error of the broken run cannot be read', async () => {
      // A message whose text cannot be made: String() of it throws.
      const message = {
        toString: () => {
          throw new Error('no text');
        },
      };
      const unreadable = Object.assign(new Error(), { message });
      const driver = await brokenRun(unreadable, () => {});
      assert.deepStrictEqual(outcomeOf(driver, plan('b1')), {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (environment): the brewer runner failed without a message',
      });
    });

    it('records the end when the broken run cannot be stopped', async () => {
      // A stop that throws: the driver must keep it from the test and record the end anyway.
      const driver = await brokenRun(new Error('the stream reader broke'), () =>
        assert.fail('the process is gone'),
      );
      assert.equal(outcomeOf(driver, plan('b1'))?.kind, 'failed');
    });

    it('stops the run whose end rejected while it still holds its lease (I2)', async () => {
      const hand = handRunner();
      const key = attemptKey.encode(plan('b1'));
      const leasedAtStop: boolean[] = [];
      order('b1');
      const driver = await open({
        runner: {
          ...hand.runner,
          start: (attempt) => {
            const run = hand.runner.start(attempt);
            return {
              ended: run.ended,
              stop: () => {
                leasedAtStop.push(store.currentLeases(now).some((l) => l.attemptKey === key));
                run.stop();
              },
            };
          },
        },
      });
      await driver.drive();
      hand.reject(plan('b1'), new Error('the stream reader broke'));
      await driver.drive();
      assert.deepStrictEqual(leasedAtStop, [true]);
      assert.deepStrictEqual(store.currentLeases(now), []);
    });

    it('stops the run whose end rejected, since its process may still run', async () => {
      const { stopped } = await rejectWith(new Error('the stream reader broke'));
      assert.deepStrictEqual(stopped, [attemptKey.encode(plan('b1'))]);
    });
  });

  describe('an end whose record throws (#278)', () => {
    const bound = (target: object, name: string | symbol) => {
      const value = Reflect.get(target, name);
      return typeof value === 'function' ? value.bind(target) : value;
    };
    /** `store`, whose next append of `ref`'s finish throws `error` once. */
    const failingFinish = (ref: AttemptRef, error: Error): EventStore => {
      let armed = true;
      return new Proxy(store, {
        get: (target, name) =>
          name !== 'withTransaction'
            ? bound(target, name)
            : <T>(fn: (tx: EventStoreTransaction) => T): T =>
                target.withTransaction((tx) =>
                  fn(
                    new Proxy(tx, {
                      get: (inner, key) =>
                        key !== 'append'
                          ? bound(inner, key)
                          : (event: Event) => {
                              const finish =
                                event.type === 'step.finished' &&
                                attemptKey.encode(event) === attemptKey.encode(ref);
                              if (armed && finish) {
                                armed = false;
                                throw error;
                              }
                              return inner.append(event);
                            },
                    }),
                  ),
                ),
      });
    };
    const outcomeOf = (driver: Driver, ref: AttemptRef) => {
      const found = driver.state().batches.get(ref.batchId)?.steps.get(ref.stepId);
      const attempt = found?.attempts.get(ref.attempt);
      return attempt?.phase === 'finished' ? attempt.outcome : undefined;
    };
    const leased = (ref: AttemptRef): boolean =>
      store.currentLeases(now).some((lease) => lease.attemptKey === attemptKey.encode(ref));

    it('records the other ends of its pass, lets their leases go and reports it', async () => {
      const { runner, end } = handRunner();
      const notices: DriverNotice[] = [];
      order('b1');
      order('b2');
      const full = new Error('the disk is full');
      const driver = await open({
        store: failingFinish(plan('b1'), full),
        runner,
        report: (notice) => notices.push(notice),
      });
      await driver.drive();
      end(plan('b1'));
      end(plan('b2'));
      await assert.doesNotReject(driver.drive());
      assert.equal(outcomeOf(driver, plan('b2'))?.kind, 'succeeded');
      assert.ok(!leased(plan('b2')));
      assert.deepStrictEqual(
        notices.filter((notice) => notice.kind === 'command_failed'),
        [
          {
            kind: 'command_failed',
            command: { kind: 'finish', ...plan('b1'), ending: succeeded },
            error: full,
          },
        ],
      );
      // b1's end is not recorded: its lease stays until it expires, and the supervisor loses it.
      assert.equal(outcomeOf(driver, plan('b1')), undefined);
      assert.ok(leased(plan('b1')));
    });

    it('lets the lease of the end that threw expire, so the supervisor loses its attempt and retries it', async () => {
      const { runner, end, started } = handRunner();
      order('b1');
      const driver = await open({
        store: failingFinish(plan('b1'), new Error('the disk is full')),
        runner,
      });
      await driver.drive();
      end(plan('b1'));
      await driver.drive();
      // The heartbeat renews no lease of a run that ended.
      now = at(4);
      await driver.tick();
      now = at(6);
      await driver.tick();
      assert.ok(!leased(plan('b1')));
      const outcome = outcomeOf(driver, plan('b1'));
      assert.equal(outcome?.kind, 'failed');
      assert.deepStrictEqual(started.at(-1), plan('b1', 2));
    });

    it('still reports a rejected run whose blocked end threw, and records the other ends', async () => {
      const { runner, end, reject } = handRunner();
      const notices: DriverNotice[] = [];
      order('b1');
      order('b2');
      const full = new Error('the disk is full');
      const broken = new Error('the stream reader broke');
      const driver = await open({
        store: failingFinish(plan('b1'), full),
        runner,
        report: (notice) => notices.push(notice),
      });
      await driver.drive();
      reject(plan('b1'), broken);
      end(plan('b2'));
      await assert.doesNotReject(driver.drive());
      assert.deepStrictEqual(
        notices
          .filter((notice) => notice.kind === 'command_failed' || notice.kind === 'run_failed')
          .map((notice) => [notice.kind, 'error' in notice ? notice.error : undefined]),
        [
          ['command_failed', full],
          ['run_failed', broken],
        ],
      );
      assert.equal(outcomeOf(driver, plan('b2'))?.kind, 'succeeded');
      assert.ok(!leased(plan('b2')));
    });

    it('records the other ends of its pass when the read after an end throws (#289)', async () => {
      const { runner, end } = handRunner();
      const notices: DriverNotice[] = [];
      order('b1');
      order('b2');
      const broken = new Error('the store could not be read');
      // The first read of the store after b1's finish is committed throws: the batchIsOver check.
      let state: 'waiting' | 'armed' | 'thrown' = 'waiting';
      const failingRead = new Proxy(store, {
        get: (target, name) => {
          if (name === 'eventsAfter') {
            return (after: number) => {
              if (state === 'armed') {
                state = 'thrown';
                throw broken;
              }
              return target.eventsAfter(after);
            };
          }
          if (name !== 'withTransaction') return bound(target, name);
          return <T>(fn: (tx: EventStoreTransaction) => T): T => {
            let finished = false;
            const result = target.withTransaction((tx) =>
              fn(
                new Proxy(tx, {
                  get: (inner, key) =>
                    key !== 'append'
                      ? bound(inner, key)
                      : (event: Event) => {
                          finished ||=
                            event.type === 'step.finished' &&
                            attemptKey.encode(event) === attemptKey.encode(plan('b1'));
                          return inner.append(event);
                        },
                }),
              ),
            );
            if (finished && state === 'waiting') state = 'armed';
            return result;
          };
        },
      });
      const driver = await open({
        store: failingRead,
        runner,
        alsoCleans: [fakeWorktrees({ root: 'attempt-settings' })],
        report: (notice) => notices.push(notice),
      });
      await driver.drive();
      end(plan('b1'));
      end(plan('b2'));
      // Now or on the next drive: no end of the pass is left behind.
      await driver.drive().catch(() => {});
      await driver.drive().catch(() => {});
      assert.equal(state, 'thrown');
      assert.deepStrictEqual(
        notices.filter((notice) => notice.kind === 'command_failed'),
        [
          {
            kind: 'command_failed',
            command: { kind: 'finish', ...plan('b1'), ending: succeeded },
            error: broken,
          },
        ],
      );
      assert.equal(outcomeOf(driver, plan('b1'))?.kind, 'succeeded');
      assert.equal(outcomeOf(driver, plan('b2'))?.kind, 'succeeded');
      assert.ok(!leased(plan('b1')));
      assert.ok(!leased(plan('b2')));
    });
  });

  describe('a start that is refused', () => {
    it('tries it once per drive, so drive ends', async () => {
      const { runner } = handRunner();
      order('b1');
      // The worktree's commit is no sha, so the guard refuses the step.started that records it.
      let creates = 0;
      const manager = fakeWorktrees({ commit: 'not-a-sha' });
      const create = manager.create.bind(manager);
      manager.create = async (ref, base) => {
        // A bound on the old endless loop: the twentieth try fails, so its attempt fails.
        if (++creates >= 20) throw new Error('enough');
        return create(ref, base);
      };
      const driver = await open({
        runner,
        worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
      });
      await driver.drive();
      assert.equal(creates, 1);
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'brewing');
    });
  });

  describe('an action step (ADR 0071)', () => {
    const url = 'https://github.com/acme/api/pull/12';
    /** Orders `batchId` and routes it to the ale recipe: plan, then the action. */
    const orderAle = (batchId: string): void => {
      const issue = Number(batchId.slice(1));
      assert.equal(
        intake.issue({ kind: 'order', batchId, order: { issue } }, now).kind,
        'accepted',
      );
      const route = {
        kind: 'route',
        batchId,
        recipe: 'ale',
        reason: 'label',
        source: 'label',
      } as const;
      assert.equal(intake.issue(route, now).kind, 'accepted');
    };

    /** Actions whose effects are a push and a pull request, applied on a host the test can fail. */
    const fakeActions = (failing: string[] = []) => {
      const applied: string[] = [];
      const asked: string[] = [];
      const actions: DriverActions = {
        due: (_state, ref) => {
          asked.push(attemptKey.encode(ref));
          return [
            { batchId: ref.batchId, effect: 'push' },
            { batchId: ref.batchId, effect: 'pull_request' },
          ];
        },
        target: {
          find: async () => undefined,
          apply: async (key) => {
            if (failing.includes(key)) {
              failing.splice(failing.indexOf(key), 1);
              throw new Error('the code host is down');
            }
            applied.push(key);
            return key.includes('pull_request') ? url : { commit: 'c'.repeat(40) };
          },
        },
        ending: () => ({ kind: 'succeeded', output: { pullRequest: url } }),
      };
      return { actions, applied, asked };
    };
    const push = JSON.stringify(['b1', 'push']);
    const pullRequest = JSON.stringify(['b1', 'pull_request']);

    it('ends a human gate at once, with no runner and no code host, and the batch waits for approve (ADR 0383)', async () => {
      const brewer = handRunner();
      assert.equal(
        intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now).kind,
        'accepted',
      );
      const route = {
        kind: 'route',
        batchId: 'b1',
        recipe: 'rack',
        reason: 'label',
        source: 'label',
      } as const;
      assert.equal(intake.issue(route, now).kind, 'accepted');
      const driver = await open({ runner: brewer.runner });
      await driver.drive();
      assert.deepStrictEqual(brewer.started, []);
      assert.deepStrictEqual(driver.state().batches.get('b1')?.lane.kind, 'stuck');
      const lane = driver.state().batches.get('b1')?.lane;
      assert.deepStrictEqual(lane?.kind === 'stuck' && lane.reason, {
        kind: 'plan_review',
        stepId: 'approval',
        attempt: 1,
      });
    });

    it("ends a human gate with the output the status comment's go line reads: regression test", async () => {
      assert.equal(
        intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now).kind,
        'accepted',
      );
      const route = {
        kind: 'route',
        batchId: 'b1',
        recipe: 'rack',
        reason: 'label',
        source: 'label',
      } as const;
      assert.equal(intake.issue(route, now).kind, 'accepted');
      const driver = await open({ runner: handRunner().runner });
      await driver.drive();
      const ended = driver.state().batches.get('b1')?.steps.get('approval')?.attempts.get(1);
      assert.deepStrictEqual(ended?.phase === 'finished' && ended.outcome, {
        kind: 'succeeded',
        output: GATE_OUTPUT,
      });
    });

    it('starts the action itself, never on the runner, applies its effects and ends it', async () => {
      const brewer = handRunner();
      const { actions, applied } = fakeActions();
      orderAle('b1');
      const driver = await open({ runner: brewer.runner, actions });
      await driver.drive();
      brewer.end(plan('b1'));
      await driver.tick();
      assert.deepStrictEqual(brewer.started, [plan('b1')]);
      assert.deepStrictEqual(applied, [push, pullRequest]);
      assert.deepStrictEqual(types(store, 'b1').slice(-4), [
        'step.scheduled open#1',
        'step.started open#1',
        'step.finished open#1',
        'batch.on_tap',
      ]);
      const finished = driver.state().batches.get('b1')?.steps.get('open')?.attempts.get(1);
      assert.deepStrictEqual(finished?.phase === 'finished' && finished.outcome, {
        kind: 'succeeded',
        output: { pullRequest: url },
      });
      assert.deepStrictEqual(driver.state().batches.get('b1')?.lane, {
        kind: 'on_tap',
        pullRequests: [url],
      });
    });

    it('starts an action while another batch is Stuck on a usage limit (ADR 1597)', async () => {
      const brewer = handRunner();
      const { actions, applied } = fakeActions();
      orderAle('b1');
      order('b2');
      const driver = await open({ runner: brewer.runner, actions });
      await driver.drive();
      brewer.end(plan('b2'), {
        kind: 'blocked',
        blockerKind: 'environment',
        summary: 'claude hit its weekly limit, which resets 3:45pm',
        outOfTokens: { kind: 'window', limit: 'weekly', resets: '3:45pm' },
      });
      await driver.tick();
      assert.equal(driver.state().batches.get('b2')?.lane.kind, 'stuck');
      brewer.end(plan('b1'));
      await driver.tick();
      assert.deepStrictEqual(applied, [push, pullRequest]);
      assert.deepStrictEqual(brewer.started, [plan('b1'), plan('b2')]);
    });

    it('records after the effects only once those the action ending calls for are applied too (#1356)', async () => {
      const brewer = handRunner();
      const { actions } = fakeActions();
      const after = JSON.stringify(['b1', 'after']);
      const onTap = (state: State): boolean => state.batches.get('b1')?.lane.kind === 'on_tap';
      // At each record after a pass: whether the effect the batch's end calls for was due and not
      // yet in the ledger, which no record may happen with.
      const recordedWith: boolean[] = [];
      const effects: DriverEffects = {
        due: (state, batchId) => (onTap(state) ? [{ batchId, effect: 'after' }] : []),
        target: { find: async () => undefined, apply: async () => ({}) },
        recorded: (state) => {
          recordedWith.push(onTap(state) && !state.effects.has(after));
          return [];
        },
      };
      orderAle('b1');
      const driver = await open({ runner: brewer.runner, actions, effects });
      await driver.drive();
      brewer.end(plan('b1'));
      await driver.tick();
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'on_tap');
      assert.ok(recordedWith.length > 0, 'the record after a pass ran');
      assert.deepStrictEqual(
        recordedWith.filter((early) => early),
        [],
      );
    });

    it('takes no lease for the action, so no supervisor loses it while its effects fail', async () => {
      const brewer = handRunner();
      const reported: DriverNotice[] = [];
      const { actions, applied } = fakeActions([push, push]);
      orderAle('b1');
      const driver = await open({
        runner: brewer.runner,
        actions,
        report: (n) => reported.push(n),
      });
      await driver.drive();
      brewer.end(plan('b1'));
      await driver.tick();
      assert.deepStrictEqual(store.currentLeases(now), []);
      now = at(30);
      await driver.tick();
      assert.deepStrictEqual(applied, []);
      assert.equal(reported.filter((notice) => notice.kind === 'effect_failed').length, 1);
      assert.equal(
        driver.state().batches.get('b1')?.steps.get('open')?.attempts.get(1)?.phase,
        'started',
      );
      await driver.tick();
      assert.deepStrictEqual(applied, [push, pullRequest]);
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'on_tap');
    });

    it('opens no pull request before the push is recorded: a failed push stops the pass', async () => {
      const brewer = handRunner();
      const { actions, applied } = fakeActions([push]);
      orderAle('b1');
      const driver = await open({ runner: brewer.runner, actions });
      await driver.drive();
      brewer.end(plan('b1'));
      await driver.tick();
      assert.deepStrictEqual(applied, []);
    });

    it('ends the attempt from the ledger when a driver before it applied both and died', async () => {
      const { actions, applied } = fakeActions();
      orderAle('b1');
      const brewer = handRunner();
      const first = await open({ runner: brewer.runner, actions: fakeActions().actions });
      await first.drive();
      brewer.end(plan('b1'));
      await first.drive();
      first.close();
      // The action's start and both effects were recorded; its end was not.
      for (const key of [push, pullRequest]) {
        const event = eventBuilders['effect.applied']({ key, result: key === push ? {} : url });
        assert.equal(intake.issue({ kind: 'record', event }, now).kind, 'accepted');
      }
      const second = await open({ actions });
      await second.tick();
      assert.deepStrictEqual(applied, []);
      assert.equal(second.state().batches.get('b1')?.lane.kind, 'on_tap');
    });

    it('applies the actions of a batch another driver holds only once it has the batch', async () => {
      const brewer = handRunner();
      const { actions, applied } = fakeActions();
      orderAle('b1');
      const driver = await open({ runner: brewer.runner, actions });
      await driver.drive();
      brewer.end(plan('b1'));
      await driver.drive();
      holdFor('other', 'b1', 10);
      await driver.applyEffects();
      assert.deepStrictEqual(applied, []);
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'brewing');
    });

    it('continues a retry of the action where the first attempt stopped: no second push', async () => {
      const brewer = handRunner();
      const { actions, applied } = fakeActions([pullRequest]);
      orderAle('b1');
      const driver = await open({ runner: brewer.runner, actions });
      await driver.drive();
      brewer.end(plan('b1'));
      await driver.tick();
      assert.deepStrictEqual(applied, [push]);
      // Past the action's deadline, the batch is Stuck; a human retries it.
      now = at(61);
      await driver.tick();
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'stuck');
      const retry = { kind: 'retry', batchId: 'b1', by: 'octocat', via: 'terminal' } as const;
      assert.equal(intake.issue(retry, now).kind, 'accepted');
      await driver.tick();
      assert.deepStrictEqual(applied, [push, pullRequest]);
      const second = driver.state().batches.get('b1')?.steps.get('open')?.attempts.get(2);
      assert.equal(second?.phase, 'finished');
      assert.deepStrictEqual(driver.state().batches.get('b1')?.lane, {
        kind: 'on_tap',
        pullRequests: [url],
      });
    });

    it('ends the action only under the batch lease, once another driver lets it go', async () => {
      const brewer = handRunner();
      const { actions } = fakeActions();
      orderAle('b1');
      const driver = await open({ runner: brewer.runner, actions });
      await driver.drive();
      brewer.end(plan('b1'));
      await driver.drive();
      for (const key of [push, pullRequest]) {
        const event = eventBuilders['effect.applied']({ key, result: key === push ? {} : url });
        assert.equal(intake.issue({ kind: 'record', event }, now).kind, 'accepted');
      }
      holdFor('other', 'b1', 10);
      await driver.applyEffects();
      assert.equal(
        driver.state().batches.get('b1')?.steps.get('open')?.attempts.get(1)?.phase,
        'started',
      );
      now = at(11);
      await driver.applyEffects();
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'on_tap');
    });

    it("applies the action's effects after the batch's other effects, and none after one fails", async () => {
      const brewer = handRunner();
      const { actions, applied } = fakeActions();
      const comment = JSON.stringify(['b1', 'comment']);
      let failing = 1;
      const effects = {
        due: (_state: State, batchId: string) =>
          batchId === 'b1' ? [{ batchId, effect: 'comment' }] : [],
        target: {
          find: async () => undefined,
          apply: async (key: string) => {
            if (failing-- > 0) throw new Error('the code host is down');
            applied.push(key);
            return null;
          },
        },
      };
      orderAle('b1');
      const driver = await open({ runner: brewer.runner, actions, effects });
      await driver.drive();
      brewer.end(plan('b1'));
      await driver.tick();
      assert.deepStrictEqual(applied, []);
      await driver.tick();
      assert.deepStrictEqual(applied, [comment, push, pullRequest]);
    });

    it('opens no pull request in the pass whose push found nothing to push', async () => {
      const brewer = handRunner();
      const applied: string[] = [];
      const emptied = (state: State): boolean =>
        (state.effects.get(push) as { empty?: boolean } | undefined)?.empty === true;
      const actions: DriverActions = {
        // As the pull request actions do: nothing more is due once the push recorded nothing.
        due: (state, ref) =>
          emptied(state)
            ? []
            : [
                { batchId: ref.batchId, effect: 'push' },
                { batchId: ref.batchId, effect: 'pull_request' },
              ],
        target: {
          find: async () => undefined,
          apply: async (key) => {
            applied.push(key);
            return key === push ? { empty: true } : url;
          },
        },
        ending: (state) =>
          emptied(state)
            ? { kind: 'failed', retryable: false, reason: 'nothing to push' }
            : { kind: 'succeeded', output: { pullRequest: url } },
      };
      orderAle('b1');
      const driver = await open({ runner: brewer.runner, actions });
      await driver.drive();
      brewer.end(plan('b1'));
      await driver.tick();
      assert.deepStrictEqual(applied, [push]);
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'stuck');
    });

    it('blocks the action on its environment when the driver has no actions to run it with', async () => {
      const brewer = handRunner();
      orderAle('b1');
      const driver = await open({ runner: brewer.runner });
      await driver.drive();
      brewer.end(plan('b1'));
      await driver.drive();
      assert.deepStrictEqual(brewer.started, [plan('b1')]);
      const attempt = driver.state().batches.get('b1')?.steps.get('open')?.attempts.get(1);
      assert.deepStrictEqual(attempt?.phase === 'finished' && attempt.outcome, {
        kind: 'failed',
        retryable: false,
        reason:
          'blocked (environment): the driver has no code host to run the openPullRequest action of step open on',
      });
      assert.deepStrictEqual(driver.state().batches.get('b1')?.lane.kind, 'stuck');
    });
  });

  describe('the deadline of a scheduled attempt a driver first takes (#1181)', () => {
    /** The deadlines `step.rescheduled` gave the attempts of `batchId`, in the order recorded. */
    const rescheduled = (batchId: string) =>
      store
        .eventsAfter(0)
        .map(({ event }) => event)
        .filter(
          (event): event is Extract<Event, { type: 'step.rescheduled' }> =>
            event.type === 'step.rescheduled' && event.batchId === batchId,
        )
        .map(({ stepId, attempt, deadlineAt }) => ({ stepId, attempt, deadlineAt }));
    const planOf = (driver: Driver, batchId: string) =>
      driver.state().batches.get(batchId)?.steps.get('plan')?.attempts.get(1);

    it('does not make a batch Stuck for a deadline that ran out while no driver ran, and starts its attempt with a new one', async () => {
      const { runner, started } = handRunner();
      // plan#1's deadline is at minute 60; the driver starts at minute 200.
      order('b1');
      now = at(200);
      const driver = await open({ runner });
      await driver.tick();
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'brewing');
      assert.deepStrictEqual(started, [plan('b1')]);
      assert.deepStrictEqual(rescheduled('b1'), [
        { stepId: 'plan', attempt: 1, deadlineAt: at(260).toISOString() },
      ]);
      const attempt = planOf(driver, 'b1');
      assert.equal(attempt?.phase === 'started' && attempt.deadlineAt, at(260).toISOString());
    });

    it('moves the deadline of every batch it takes, not of one alone', async () => {
      const { runner, started } = handRunner();
      order('b1');
      order('b2');
      now = at(200);
      const driver = await open({ runner });
      await driver.tick();
      for (const batchId of ['b1', 'b2']) {
        assert.equal(driver.state().batches.get(batchId)?.lane.kind, 'brewing', batchId);
        assert.deepStrictEqual(rescheduled(batchId), [
          { stepId: 'plan', attempt: 1, deadlineAt: at(260).toISOString() },
        ]);
      }
      assert.deepStrictEqual(started, [plan('b1'), plan('b2')]);
    });

    it('still makes the batch Stuck when the attempt runs past its new deadline', async () => {
      const { runner } = handRunner();
      order('b1');
      now = at(200);
      const driver = await open({ runner });
      await driver.tick();
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'brewing');
      now = at(261);
      await driver.tick();
      const lane = driver.state().batches.get('b1')?.lane;
      assert.equal(lane?.kind, 'stuck');
      assert.deepStrictEqual(lane.reason, {
        kind: 'deadline_passed',
        stepId: 'plan',
        deadlineAt: at(260).toISOString(),
      });
    });

    it('leaves the deadline of an attempt it started as it was, which still passes: regression test', async () => {
      const { runner, started } = handRunner();
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      assert.deepStrictEqual(started, [plan('b1')]);
      now = at(61);
      await driver.tick();
      const lane = driver.state().batches.get('b1')?.lane;
      assert.equal(lane?.kind, 'stuck');
      assert.deepStrictEqual(lane.reason, {
        kind: 'deadline_passed',
        stepId: 'plan',
        deadlineAt: at(60).toISOString(),
      });
      assert.deepStrictEqual(rescheduled('b1'), []);
    });

    it('moves the deadline of no batch another driver holds: regression test', async () => {
      const { runner, started } = handRunner();
      order('b1');
      now = at(200);
      holdFor('session-7', 'b1', 300);
      const driver = await open({ runner });
      await driver.tick();
      assert.deepStrictEqual(started, []);
      assert.deepStrictEqual(rescheduled('b1'), []);
      assert.equal(planOf(driver, 'b1')?.phase, 'scheduled');
    });
  });

  describe('a continued order and the open-order limit (ADR 0464)', () => {
    const accept = (command: Parameters<CommandLog['issue']>[0]): void => {
      const decision = intake.issue(command, now);
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    };
    const pause = (issue?: number): void => accept(pauseCommand(issue));
    const resume = (issue?: number): void => accept(continueCommand(issue));
    /** Orders `batchId` and routes it to `recipe`: its first step is scheduled. */
    const orderAs = (batchId: string, recipe: string): void => {
      const issue = Number(batchId.slice(1));
      accept({ kind: 'order', batchId, order: { issue } });
      accept({ kind: 'route', batchId, recipe, reason: 'label', source: 'label' });
    };
    const lane = (driver: Driver, batchId: string) =>
      driver.state().batches.get(batchId)?.lane.kind;
    /** Both ticks: the first records what ended, the second starts what its slot freed. */
    const settle = async (driver: Driver): Promise<void> => {
      await driver.tick();
      await driver.tick();
    };

    it('starts the attempt of a continued order at once while the open orders are below the limit: regression test', async () => {
      const { runner, started } = handRunner();
      orderAs('b1', 'half');
      orderAs('b2', 'half');
      pause(1);
      const driver = await open({ runner, openOrders: 2 });
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b2')]);
      resume(1);
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b2'), plan('b1')]);
    });

    it('starts nothing of a continued order at the limit, and starts it once a slot frees', async () => {
      const { runner, started, end } = handRunner();
      for (const batchId of ['b1', 'b2', 'b3']) orderAs(batchId, 'half');
      pause(3);
      const driver = await open({ runner, openOrders: 2 });
      await driver.tick();
      resume(3);
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b1'), plan('b2')]);
      assert.equal(lane(driver, 'b3'), 'brewing');
      end(plan('b1'));
      await settle(driver);
      assert.equal(lane(driver, 'b1'), 'on_tap');
      assert.deepStrictEqual(started, [plan('b1'), plan('b2'), plan('b3')]);
    });

    it('gives a continued order no deadline while it waits for a slot, so it is not Stuck past its step deadline', async () => {
      const { runner, started } = handRunner();
      // The two that hold the slots must not run out of time: a Stuck order holds none.
      for (const batchId of ['b1', 'b2']) orderAs(batchId, 'cask');
      orderAs('b3', 'half');
      pause(3);
      const driver = await open({ runner, openOrders: 2 });
      await driver.tick();
      resume(3);
      now = at(200);
      await driver.tick();
      assert.equal(lane(driver, 'b3'), 'brewing');
      assert.equal(
        driver.state().batches.get('b3')?.steps.get('plan')?.attempts.get(1)?.phase,
        'scheduled',
      );
      assert.deepStrictEqual(started, [plan('b1'), plan('b2')]);
    });

    it('starts the orders continue --all continues one slot at a time, in the order their batches were ordered', async () => {
      const { runner, started, end } = handRunner();
      for (const batchId of ['b7', 'b5', 'b6']) orderAs(batchId, 'half');
      pause();
      const driver = await open({ runner, openOrders: 1 });
      await driver.tick();
      assert.deepStrictEqual(started, []);
      resume();
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b7')]);
      end(plan('b7'));
      await settle(driver);
      assert.deepStrictEqual(started, [plan('b7'), plan('b5')]);
      end(plan('b5'));
      await settle(driver);
      assert.deepStrictEqual(started, [plan('b7'), plan('b5'), plan('b6')]);
    });

    it('keeps the slot of a paused order while its attempt runs, and hands it to a waiting continued order when that attempt ends', async () => {
      const { runner, started, end } = handRunner();
      orderAs('b1', 'pint');
      orderAs('b2', 'pint');
      pause(2);
      const driver = await open({ runner, openOrders: 1 });
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b1')]);
      pause(1);
      resume(2);
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b1')]);
      end(plan('b1'));
      await settle(driver);
      assert.deepStrictEqual(started, [plan('b1'), plan('b2')]);
      assert.equal(
        driver.state().batches.get('b1')?.steps.get('implement')?.attempts.get(1)?.phase,
        'scheduled',
      );
    });

    it('holds no slot for an order that waits at a first-step gate, rack as the recipe', async () => {
      orderAs('b1', 'rack');
      const driver = await open({ openOrders: 1 });
      await driver.drive();
      assert.equal(lane(driver, 'b1'), 'stuck');
      assert.deepStrictEqual([...openOrders(driver.state()).keys()], []);
    });
  });

  describe('a pause (ADR 0202)', () => {
    const who = { by: 'ada', via: 'terminal' } as const;
    const pause = (issue?: number, stopAt?: number): void => {
      const decision = intake.issue(
        {
          kind: 'pause',
          ...(issue === undefined ? {} : { order: { issue } }),
          ...who,
          ...(stopAt === undefined ? {} : { stopAt: { at: at(stopAt), zone: 'UTC' } }),
        },
        now,
      );
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    };
    const resume = (issue?: number): void => {
      const order = issue === undefined ? {} : { order: { issue } };
      const decision = intake.issue({ kind: 'continue', ...order, ...who }, now);
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    };

    it('starts no attempt of a paused order, and starts it once the order continues', async () => {
      const { runner, started } = handRunner();
      order('b1');
      order('b2');
      pause(1);
      const driver = await open({ runner });
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b2')]);
      resume(1);
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b2'), plan('b1')]);
    });

    it('starts nothing at all under --all, a batch ordered after it neither', async () => {
      const { runner, started } = handRunner();
      order('b1');
      pause();
      // A person's own order is not held; what it schedules is.
      assert.equal(
        intake.issue({ kind: 'order_again', batchId: 'b2', order: { issue: 2 }, ...who }, now).kind,
        'accepted',
      );
      const driver = await open({ runner });
      await driver.tick();
      assert.deepStrictEqual(started, []);
    });

    it('lets a running attempt end at its own point, and starts nothing after it', async () => {
      const { runner, started, stopped, end } = handRunner();
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      pause(1, 30);
      now = at(10);
      await driver.tick();
      assert.deepStrictEqual(stopped, []);
      end(plan('b1'));
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b1')]);
      const implement = driver.state().batches.get('b1')?.steps.get('implement');
      assert.equal(implement?.attempts.get(1)?.phase, 'scheduled');
      assert.deepStrictEqual(types(store, 'b1').slice(-2), [
        'step.finished plan#1',
        'step.scheduled implement#1',
      ]);
    });

    it('stops what still runs at the stopAt, as stopped by the pause, and runs it again on continue', async () => {
      const { runner, started, stopped } = handRunner();
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      pause(1, 30);
      now = at(29);
      await driver.tick();
      assert.deepStrictEqual(stopped, []);
      now = at(30);
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(stopped, [attemptKey.encode(plan('b1'))]);
      const step = driver.state().batches.get('b1')?.steps.get('plan');
      const first = step?.attempts.get(1);
      assert.equal(first?.phase === 'finished' && first.paused, true);
      assert.equal(step?.attempts.get(2)?.phase, 'scheduled');
      assert.deepStrictEqual(started, [plan('b1')]);
      resume(1);
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b1'), plan('b1', 2)]);
    });

    it('starts nothing paused after a restart, and goes on once continued', async () => {
      const first = handRunner();
      order('b1');
      pause(1);
      const driver = await open({ runner: first.runner });
      await driver.tick();
      driver.close();
      drivers.splice(drivers.indexOf(driver), 1);
      const second = handRunner();
      const again = await open({ runner: second.runner });
      await again.tick();
      assert.deepStrictEqual(second.started, []);
      resume(1);
      await again.tick();
      assert.deepStrictEqual(second.started, [plan('b1')]);
    });

    it('gives the attempt of a paused order a new deadline on continue only, not when the driver first takes the batch: regression test', async () => {
      const { runner, started } = handRunner();
      const rescheduled = () =>
        types(store, 'b1').filter((type) => type.startsWith('step.rescheduled'));
      order('b1');
      pause(1);
      now = at(200);
      const driver = await open({ runner });
      await driver.tick();
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'brewing');
      assert.deepStrictEqual(rescheduled(), []);
      assert.deepStrictEqual(started, []);
      resume(1);
      assert.deepStrictEqual(rescheduled(), ['step.rescheduled plan#1']);
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b1')]);
      assert.equal(
        driver.state().batches.get('b1')?.steps.get('plan')?.attempts.get(1)?.deadlineAt,
        at(260).toISOString(),
      );
    });
  });

  describe('a wind-down (#1239)', () => {
    const windDown = (): void => {
      const decision = intake.issue(windDownCommand(), now);
      assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    };
    const implement = (batchId: string): AttemptRef => ({
      batchId,
      stepId: 'implement',
      attempt: 1,
    });

    it('starts the scheduled attempt of a batch that brews, as it would without it', async () => {
      const { runner, started } = handRunner();
      order('b1');
      windDown();
      const driver = await open({ runner });
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b1')]);
    });

    it('goes on to the next step of a running batch once its attempt ends', async () => {
      const { runner, started, end } = handRunner();
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      windDown();
      end(plan('b1'));
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b1'), implement('b1')]);
    });

    it('stops no running attempt', async () => {
      const { runner, started, stopped } = handRunner();
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      assert.deepStrictEqual(started, [plan('b1')]);
      windDown();
      await driver.tick();
      assert.deepStrictEqual(stopped, []);
    });
  });

  describe('a usage limit makes the batch Stuck for the engineer (ADR 1597)', () => {
    const limitedBy = (limit: 'weekly' | 'Opus' | 'Sonnet', resets = '3:45pm'): Ending => ({
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `claude hit its ${limit} limit, which resets ${resets}: no request goes through until then, so switch the agent or wait, then retry the step`,
      outOfTokens: { kind: 'window', limit, resets },
    });
    const limited = limitedBy('weekly');
    const stuckAt = (driver: Driver, batchId: string) => {
      const lane = driver.state().batches.get(batchId)?.lane;
      return lane?.kind === 'stuck' ? lane.reason : undefined;
    };

    it('leaves the batch Stuck on the environment with the ending’s summary, at the step that hit it', async () => {
      const { runner, end } = handRunner();
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      end(plan('b1'), limited);
      await driver.tick();
      assert.deepStrictEqual(stuckAt(driver, 'b1'), {
        kind: 'blocked',
        stepId: 'plan',
        blockerKind: 'environment',
        summary: limited.kind === 'blocked' ? limited.summary : '',
      });
    });

    it('starts no attempt of the step again by itself, whenever the window reopens', async () => {
      const { runner, started, end } = handRunner();
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      end(plan('b1'), limited);
      await driver.tick();
      // Past the reset claude named, and past a day: nothing starts the step again but a person.
      for (const later of [at(61), at(24 * 60), at(7 * 24 * 60)]) {
        now = later;
        await driver.tick();
      }
      assert.deepStrictEqual(started, [plan('b1')]);
      assert.equal(stuckAt(driver, 'b1')?.kind, 'blocked');
    });

    for (const limit of ['weekly', 'Opus', 'Sonnet'] as const) {
      it(`holds no other batch's brewer at a ${limit} limit, whatever its model: it starts at once`, async () => {
        const { runner, started, end } = handRunner();
        order('b1');
        const driver = await open({ runner });
        await driver.drive();
        end(plan('b1'), limitedBy(limit));
        await driver.tick();
        order('b2');
        await driver.tick();
        assert.equal(stuckAt(driver, 'b1')?.kind, 'blocked');
        assert.deepStrictEqual(started, [plan('b1'), plan('b2')]);
      });
    }

    it('starts the step again at a person’s retry, with no reopen to wait for', async () => {
      const { runner, started, end } = handRunner();
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      end(plan('b1'), limited);
      await driver.tick();
      const retry = { kind: 'retry', batchId: 'b1', by: 'octocat', via: 'terminal' } as const;
      assert.equal(intake.issue(retry, now).kind, 'accepted');
      await driver.drive();
      assert.deepStrictEqual(started, [plan('b1'), plan('b1', 2)]);
      assert.equal(driver.state().batches.get('b1')?.lane.kind, 'brewing');
    });

    it('keeps the batch Stuck after a restart, and starts no brewer for it', async () => {
      const first = handRunner();
      order('b1');
      const driver = await open({ runner: first.runner });
      await driver.drive();
      first.end(plan('b1'), limited);
      await driver.tick();
      driver.close();
      drivers.splice(drivers.indexOf(driver), 1);
      const second = handRunner();
      const again = await open({ runner: second.runner });
      now = at(24 * 60);
      await again.tick();
      assert.deepStrictEqual(second.started, []);
      assert.equal(stuckAt(again, 'b1')?.kind, 'blocked');
    });

    it('starts an attempt that runs no brewer, such as a check, beside a Stuck batch: regression test', async () => {
      const { runner, started, end } = handRunner();
      order('b1');
      const driver = await open({ runner, brews: (ref) => ref.batchId !== 'b2' });
      await driver.drive();
      end(plan('b1'), limited);
      await driver.tick();
      order('b2');
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b1'), plan('b2')]);
    });

    it('leaves a spend limit as it was, Stuck on the environment with no other batch held: regression test', async () => {
      const { runner, started, end } = handRunner();
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      const summary =
        "claude hit its org's monthly spend limit: no request goes through until the limit is raised, then retry the step";
      end(plan('b1'), { kind: 'blocked', blockerKind: 'environment', summary });
      await driver.tick();
      order('b2');
      await driver.tick();
      assert.deepStrictEqual(stuckAt(driver, 'b1'), {
        kind: 'blocked',
        stepId: 'plan',
        blockerKind: 'environment',
        summary,
      });
      assert.deepStrictEqual(started, [plan('b1'), plan('b2')]);
    });
  });
});
