// One batch's error stops no other's work in the driver's tick: two batches on an
// in-memory store, a runner the test ends by hand, and a throw at one site of one batch.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type AttemptRef, attemptKey } from '../../src/engine/attempt-key.ts';
import type { BaseMerge } from '../../src/engine/base-merge.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { Ending } from '../../src/engine/decide.ts';
import {
  type Driver,
  type DriverEffects,
  type DriverNotice,
  type DriverOptions,
  openDriver,
} from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { OrderCheck } from '../../src/engine/order-changes.ts';
import type { Recipe } from '../../src/engine/recipes.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { StateBranchStopError } from '../../src/engine/state-branch.ts';
import { messageOf } from '../../src/platform/errors.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';

const minute = 60_000;
const t0 = new Date('2026-11-06T12:00:00.000Z');
const at = (minutes: number): Date => new Date(t0.getTime() + minutes * minute);
const succeeded: Ending = {
  kind: 'succeeded',
  output: { status: 'done', summary: 'Done', assumptions: [] },
};
const boom = new Error('boom');
const plan = (batchId: string, attempt = 1): AttemptRef => ({ batchId, stepId: 'plan', attempt });
const implement = (batchId: string): AttemptRef => ({ batchId, stepId: 'implement', attempt: 1 });
// The repository a batch is ordered in when its attempts read its issue before they start.
const issueRepo = 'acme/app';
const unread = (reason: string): string =>
  `the order could not be checked for changes since its approval: ${reason}`;
/** The read of a batch's issue before its attempt starts: `reads` throws for a batch, or answers. */
const issueRead =
  (reads: (batch: { id: string }) => void): OrderCheck =>
  async (batch) => {
    reads(batch);
    return undefined;
  };

/** Attempts that run until the test ends them, and `stop`s that throw for what `stopThrows` says. */
const handRunner = (stopThrows: (ref: AttemptRef) => boolean = () => false) => {
  const running = new Map<string, (end: AttemptEnd) => void>();
  const started: AttemptRef[] = [];
  const stops: AttemptRef[] = [];
  const runner: BrewerRunner = {
    start: ({ ref }: AttemptStart) => {
      started.push(ref);
      const key = attemptKey.encode(ref);
      return {
        ended: new Promise<AttemptEnd>((resolve) => running.set(key, resolve)),
        stop: () => {
          stops.push(ref);
          if (stopThrows(ref)) throw boom;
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
  const end = (ref: AttemptRef, ending: Ending = succeeded): void => {
    const key = attemptKey.encode(ref);
    const resolve = running.get(key);
    assert.ok(resolve, `${key} runs`);
    running.delete(key);
    resolve({ ending });
  };
  return { runner, started, stops, end };
};

describe('one batch that throws in the driver (ADR 0328)', () => {
  let store: EventStore;
  let now: Date;
  let intake: CommandLog;
  let notices: DriverNotice[];
  // While true, the recipe `bad` throws when a deadline asks whether a step is interactive.
  let broken: boolean;
  // While true, `bad` throws when the supervisor asks for a stall limit, counting each.
  let stallBroken: boolean;
  let stallsAsked: number;
  // While true, `bad` throws when a start asks whether its step merges the base.
  let mergeBroken: boolean;
  const drivers: Driver[] = [];

  const pint = fakeRecipe({ steps: ['plan', 'implement'] });
  const bad: Recipe = {
    ...pint,
    interactive: (stepId) => {
      if (broken) throw boom;
      return pint.interactive(stepId);
    },
    mergesBase: (stepId) => {
      if (mergeBroken) throw boom;
      return pint.mergesBase(stepId);
    },
    // The supervisor asks every batch's running step this, whoever holds the batch.
    stall: (stepId) => {
      if (stallBroken) {
        stallsAsked++;
        throw boom;
      }
      return pint.stall(stepId);
    },
  };
  const recipes = fakeRecipes({ pint, bad });

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    now = t0;
    intake = createCommandLog({ store, recipes });
    notices = [];
    broken = false;
    stallBroken = false;
    stallsAsked = 0;
    mergeBroken = false;
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  /** Orders `batchId` (in `repo`, when given) and routes it to `recipe`: plan#1 is scheduled. */
  const order = (batchId: string, recipe = 'pint', repo?: string): void => {
    const issue = Number(batchId.slice(1));
    const ordered = { issue, ...(repo === undefined ? {} : { repo }) };
    assert.equal(intake.issue({ kind: 'order', batchId, order: ordered }, now).kind, 'accepted');
    const route = { kind: 'route', batchId, recipe, reason: 'label', source: 'label' } as const;
    assert.equal(intake.issue(route, now).kind, 'accepted');
  };
  const open = async (options: Partial<DriverOptions> = {}): Promise<Driver> => {
    const driver = await openDriver({
      store,
      runner: handRunner().runner,
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      report: (notice) => notices.push(notice),
      ...options,
    });
    drivers.push(driver);
    return driver;
  };
  const failures = (): object[] =>
    notices.flatMap((notice): object[] =>
      notice.kind === 'batch_failed'
        ? [{ kind: notice.kind, batchId: notice.batchId, pass: notice.pass }]
        : notice.kind === 'batch_effects_failed'
          ? [{ kind: notice.kind, batchId: notice.batchId }]
          : [],
    );
  const laneOf = (driver: Driver, batchId: string) => driver.state().batches.get(batchId)?.lane;
  /** The recorded ends of the first attempt of plan of `batchId`. */
  const planEnds = (batchId: string) =>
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
  const expiredLease = (ref: AttemptRef, owner = 'gone'): string => {
    const key = attemptKey.encode(ref);
    store.withTransaction((tx) => tx.putLease({ attemptKey: key, owner, expiresAt: now }));
    return key;
  };
  /** Records the start of `ref` as a driver before this one would have. */
  const startedBefore = (ref: AttemptRef): void => {
    const event = eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref });
    assert.equal(intake.issue({ kind: 'record', event }, now).kind, 'accepted');
  };

  describe('in drive', () => {
    it("a batch that throws in drive leaves the other batch's attempt started in the same tick", async () => {
      const { runner, started } = handRunner();
      order('b1', 'pint', issueRepo);
      order('b2', 'pint', issueRepo);
      const orderCheck = issueRead(({ id }) => {
        if (id === 'b1') throw boom;
      });
      const driver = await open({ runner, orderCheck });
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b2')]);
      assert.deepStrictEqual(failures(), [{ kind: 'batch_failed', batchId: 'b1', pass: 'drive' }]);
    });

    it('a drive with a batch that throws ends, and reports it once', async () => {
      const { runner, started } = handRunner();
      order('b1', 'pint', issueRepo);
      order('b2', 'pint', issueRepo);
      let asked = 0;
      // Past 50 it answers, so a drive that would ask for ever ends and fails the count below.
      const orderCheck = issueRead(({ id }) => {
        if (id === 'b1' && ++asked <= 50) throw boom;
      });
      const driver = await open({ runner, orderCheck });
      await driver.drive();
      // b2's start is a move, so the drive passed over the batches again and set b1 aside there.
      assert.deepStrictEqual(started, [plan('b2')]);
      assert.equal(asked, 1);
      assert.equal(failures().length, 1);
    });

    it('sets a batch aside whole: a parallel child after the one that threw waits, and the drive ends (regression test)', async () => {
      const { runner, started } = handRunner();
      const lenses = fakeRecipe({
        steps: ['lenses'],
        groups: { lenses: ['first', 'second', 'third'] },
      });
      const those = fakeRecipes({ lenses });
      const log = createCommandLog({ store, recipes: those });
      log.issue({ kind: 'order', batchId: 'b1', order: { issue: 1, repo: issueRepo } }, now);
      const route = {
        kind: 'route',
        batchId: 'b1',
        recipe: 'lenses',
        reason: 'label',
        source: 'label',
      } as const;
      assert.equal(log.issue(route, now).kind, 'accepted');
      // The batch's second read, which is its second step's, throws.
      let reads = 0;
      const orderCheck = issueRead(() => {
        if (++reads === 2) throw boom;
      });
      const driver = await open({ recipes: those, runner, orderCheck });
      await driver.drive();
      assert.deepStrictEqual(started, [{ batchId: 'b1', stepId: 'first', attempt: 1 }]);
      assert.deepStrictEqual(failures(), [{ kind: 'batch_failed', batchId: 'b1', pass: 'drive' }]);
    });

    it('tries a batch that threw again on the next drive, and starts it once it reads', async () => {
      const { runner, started } = handRunner();
      order('b1', 'pint', issueRepo);
      let throws = true;
      const orderCheck = issueRead(() => {
        if (throws) throw boom;
      });
      const driver = await open({ runner, orderCheck });
      await driver.drive();
      assert.deepStrictEqual(started, []);
      throws = false;
      await driver.drive();
      assert.deepStrictEqual(started, [plan('b1')]);
    });

    it('an attempt whose runner start throws ends visibly: blocked on its environment, its lease gone', async () => {
      const { runner: hand, started } = handRunner();
      const runner: BrewerRunner = {
        ...hand,
        start: (attempt) => {
          if (attempt.ref.batchId === 'b1') throw boom;
          return hand.start(attempt);
        },
      };
      order('b1');
      order('b2');
      const driver = await open({ runner });
      await driver.tick();
      const lane = laneOf(driver, 'b1');
      assert.equal(lane?.kind, 'stuck');
      assert.equal(lane?.kind === 'stuck' && lane.reason.kind, 'blocked');
      const finished = store
        .eventsAfter(0)
        .map(({ event }) => event)
        .find((event) => event.type === 'step.finished' && event.batchId === 'b1');
      assert.deepStrictEqual(finished?.type === 'step.finished' && finished.outcome, {
        kind: 'failed',
        retryable: false,
        reason: 'blocked (environment): boom',
      });
      assert.deepStrictEqual(
        store.currentLeases(now).map(({ attemptKey: key }) => key),
        [attemptKey.encode(plan('b2'))],
      );
      assert.ok(notices.some((notice) => notice.kind === 'run_failed'));
      assert.deepStrictEqual(started, [plan('b2')]);
    });

    it('an attempt whose start throws after it is recorded ends the same way', async () => {
      const { runner, started } = handRunner();
      order('b1', 'bad');
      order('b2');
      mergeBroken = true;
      const worktrees = [
        {
          repo: 'acme/api',
          base: 'origin/main',
          manager: fakeWorktrees(),
          merge: {} as BaseMerge,
        },
      ];
      const driver = await open({ runner, worktrees });
      await driver.drive();
      assert.equal(laneOf(driver, 'b1')?.kind, 'stuck');
      assert.ok(notices.some((notice) => notice.kind === 'run_failed'));
      assert.deepStrictEqual(failures(), []);
      assert.deepStrictEqual(started, [plan('b2')]);
      assert.ok(
        !store
          .currentLeases(now)
          .some(({ attemptKey: key }) => key === attemptKey.encode(plan('b1'))),
        'its lease goes',
      );
    });

    it('a whose-batch check that throws is said of the batch, and stops no other', async () => {
      const { runner, started } = handRunner();
      order('b1');
      order('b2');
      const takes = (batchId: string) => {
        if (batchId === 'b1') throw boom;
        return true;
      };
      const driver = await open({ runner, takes });
      await driver.drive();
      assert.deepStrictEqual(started, [plan('b2')]);
      assert.deepStrictEqual(failures(), [{ kind: 'batch_failed', batchId: 'b1', pass: 'drive' }]);
    });

    it("an attempt whose limits throw ends the same way, and the other batch's attempt starts", async () => {
      const { runner, started } = handRunner();
      order('b1');
      order('b2');
      const limits = (ref: AttemptRef) => {
        if (ref.batchId === 'b1') throw boom;
        return defaultLimits;
      };
      const driver = await open({ runner, limits });
      await driver.drive();
      assert.equal(laneOf(driver, 'b1')?.kind, 'stuck');
      assert.deepStrictEqual(started, [plan('b2')]);
    });

    it("an end whose tip cannot be read is recorded as a retryable failure, and the pass's other ends are recorded (#1754)", async () => {
      const { runner, end } = handRunner();
      order('b1');
      order('b2');
      // The tip of b1's branch, read when its attempt ends, cannot be read.
      const manager = fakeWorktrees();
      const worktrees = [
        {
          repo: 'acme/api',
          base: 'origin/main',
          manager: {
            ...manager,
            tip: async (ref: AttemptRef) => {
              if (ref.batchId === 'b1') throw boom;
              return manager.tip(ref);
            },
          },
          merge: {} as BaseMerge,
        },
      ];
      const driver = await open({ runner, worktrees });
      await driver.drive();
      end(plan('b1'));
      end(plan('b2'));
      await driver.drive();
      assert.deepStrictEqual(failures(), []);
      assert.equal(driver.state().batches.get('b2')?.steps.get('implement')?.attempts.size, 1);
      // Its end is recorded as a failure that a retry follows, and its lease is let go.
      const [recorded, ...others] = planEnds('b1');
      assert.deepStrictEqual(others, []);
      assert.equal(recorded?.outcome.kind, 'failed');
      assert.equal(recorded?.outcome.kind === 'failed' && recorded.outcome.retryable, true);
      assert.match(recorded?.outcome.kind === 'failed' ? recorded.outcome.reason : '', /boom/);
      assert.ok(
        !store
          .currentLeases(now)
          .some(({ attemptKey: key }) => key === attemptKey.encode(plan('b1'))),
      );
    });

    it('a cleanup whose reading throws is reported and stays for the next drive, after the others', async () => {
      const { runner, started } = handRunner();
      order('b1');
      order('b2');
      // The lease list a cleanup reads first fails, the second time a drive reads the leases.
      let reads = Number.NEGATIVE_INFINITY;
      const faulty: EventStore = {
        ...store,
        currentLeases: (when) => {
          if (++reads === 2) throw boom;
          return store.currentLeases(when);
        },
      };
      const cleans: (string | undefined)[] = [];
      const clean = async (_: unknown, { batchId }: { batchId?: string }) => {
        cleans.push(batchId);
        return { done: [], kept: [], failed: [] };
      };
      const driver = await open({
        store: faulty,
        runner,
        alsoCleans: [{ root: 'settings', clean }],
      });
      assert.equal(
        intake.issue({ kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' }, now).kind,
        'accepted',
      );
      cleans.length = 0;
      reads = 0;
      await driver.drive();
      await driver.cleaning();
      assert.deepStrictEqual(started, [plan('b2')]);
      assert.deepStrictEqual(failures(), [
        { kind: 'batch_failed', batchId: 'b1', pass: 'cleanup' },
      ]);
      assert.deepStrictEqual(cleans, []);
      await driver.drive();
      await driver.cleaning();
      assert.deepStrictEqual(cleans, ['b1']);
    });

    it('a store fault on a batch another driver holds is not reported as its own', async () => {
      const { runner, started } = handRunner();
      order('b1');
      order('b2');
      store.withTransaction((tx) =>
        tx.putBatchLease({ batchId: 'b1', owner: 'session', expiresAt: at(5) }),
      );
      let fail = false;
      const faulty: EventStore = {
        ...store,
        withTransaction: (work) => {
          if (fail) {
            fail = false;
            throw boom;
          }
          return store.withTransaction(work);
        },
      };
      const driver = await open({ store: faulty, runner });
      fail = true;
      await driver.drive();
      assert.equal(fail, false, 'the fault came');
      assert.deepStrictEqual(started, [plan('b2')]);
      assert.deepStrictEqual(failures(), []);
    });

    it('a store that cannot say whose batch it is still says the fault (regression test)', async () => {
      const { runner } = handRunner();
      order('b1');
      let fail = false;
      const faulty: EventStore = {
        ...store,
        withTransaction: (work) => {
          if (fail) throw boom;
          return store.withTransaction(work);
        },
        batchLeases: (when) => {
          if (fail) throw boom;
          return store.batchLeases(when);
        },
      };
      const driver = await open({ store: faulty, runner });
      fail = true;
      await driver.drive();
      fail = false;
      assert.deepStrictEqual(failures(), [{ kind: 'batch_failed', batchId: 'b1', pass: 'drive' }]);
    });

    it('a store fault on a batch this driver takes is reported', async () => {
      const { runner } = handRunner();
      order('b1');
      let fail = false;
      const faulty: EventStore = {
        ...store,
        withTransaction: (work) => {
          if (fail) {
            fail = false;
            throw boom;
          }
          return store.withTransaction(work);
        },
      };
      const driver = await open({ store: faulty, runner });
      fail = true;
      await driver.drive();
      assert.equal(fail, false, 'the fault came');
      assert.deepStrictEqual(failures(), [{ kind: 'batch_failed', batchId: 'b1', pass: 'drive' }]);
    });
  });

  describe("in the tick's pass over the runs", () => {
    it('a run whose stop throws leaves the other batch driven, and is stopped again on the next tick', async () => {
      const { runner, started, stops, end } = handRunner(({ batchId }) => batchId === 'b1');
      order('b1');
      order('b2');
      const driver = await open({ runner });
      await driver.drive();
      assert.equal(
        intake.issue({ kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' }, now).kind,
        'accepted',
      );
      end(plan('b2'));
      await driver.tick();
      assert.deepStrictEqual(started, [plan('b1'), plan('b2'), implement('b2')]);
      assert.deepStrictEqual(failures(), [{ kind: 'batch_failed', batchId: 'b1', pass: 'runs' }]);
      assert.deepStrictEqual(stops, [plan('b1')]);
      await driver.tick();
      assert.deepStrictEqual(stops, [plan('b1'), plan('b1')]);
    });

    it('a run whose stop threw is said to have recovered once stopped while its batch waits for its files', async () => {
      let waits = false;
      const { runner, stops } = handRunner(() => !waits);
      order('b1');
      const driver = await open({
        runner,
        holds: () => !waits,
        waiting: {
          waits: () => waits,
          effects: {
            due: () => [],
            target: { find: async () => undefined, apply: async () => null },
          },
        },
      });
      await driver.drive();
      assert.equal(
        intake.issue({ kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' }, now).kind,
        'accepted',
      );
      await driver.tick();
      assert.deepStrictEqual(failures(), [{ kind: 'batch_failed', batchId: 'b1', pass: 'runs' }]);
      waits = true;
      await driver.tick();
      assert.deepStrictEqual(stops, [plan('b1'), plan('b1')]);
      assert.deepStrictEqual(
        notices.filter((notice) => notice.kind === 'batch_recovered'),
        [{ kind: 'batch_recovered', batchId: 'b1', pass: 'runs' }],
      );
    });

    it('a close whose first stop throws stops the other runs and lets the lock go', async () => {
      const { runner, stops } = handRunner(({ batchId }) => batchId === 'b1');
      order('b1');
      order('b2');
      let released = 0;
      const lock = () => ({
        ...fakeLock('cellar'),
        release: () => {
          released++;
        },
      });
      const driver = await open({ runner, lock });
      await driver.drive();
      drivers.splice(0);
      driver.close();
      assert.deepStrictEqual(stops, [plan('b1'), plan('b2')]);
      assert.equal(released, 1);
    });

    it("a run whose stop at its pause's stopAt throws is stopped again on the next tick", async () => {
      let throws = true;
      const { runner, stops } = handRunner(() => throws);
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      const pause = {
        kind: 'pause',
        order: { issue: 1 },
        by: 'ada',
        via: 'terminal',
        stopAt: { at: at(1), zone: 'UTC' },
      } as const;
      assert.equal(intake.issue(pause, now).kind, 'accepted');
      now = at(2);
      await driver.tick();
      assert.deepStrictEqual(stops, [plan('b1')]);
      throws = false;
      await driver.tick();
      assert.deepStrictEqual(stops, [plan('b1'), plan('b1')]);
      await driver.tick();
      assert.equal(stops.length, 2);
      // It ended as its pause stopped it, so no attempt of it is spent.
      const finished = store
        .eventsAfter(0)
        .map(({ event }) => event)
        .find((event) => event.type === 'step.finished');
      assert.equal(finished?.type === 'step.finished' && finished.paused, true);
    });
  });

  describe('in the supervisor', () => {
    it("a batch that throws in the supervisor loses no other batch's deadline", async () => {
      const { runner } = handRunner();
      order('b1', 'bad');
      order('b2');
      const driver = await open({ runner });
      await driver.drive();
      broken = true;
      now = at(61);
      await driver.tick();
      assert.equal(laneOf(driver, 'b2')?.kind, 'stuck');
      assert.equal(laneOf(driver, 'b1')?.kind, 'brewing');
      assert.deepStrictEqual(failures(), [
        { kind: 'batch_failed', batchId: 'b1', pass: 'supervisor' },
      ]);
    });

    it('a batch that threw in the supervisor meets its deadline once it reads', async () => {
      const { runner } = handRunner();
      order('b1', 'bad');
      const driver = await open({ runner });
      await driver.drive();
      broken = true;
      now = at(61);
      await driver.tick();
      broken = false;
      now = at(62);
      await driver.tick();
      assert.equal(laneOf(driver, 'b1')?.kind, 'stuck');
    });

    it('an expired lease whose batch cannot be read stays for the next tick', async () => {
      const { runner } = handRunner();
      order('b1', 'bad');
      order('b2');
      const driver = await open({ runner, takes: () => false });
      startedBefore(plan('b1'));
      startedBefore(plan('b2'));
      const sick = expiredLease(plan('b1'));
      const well = expiredLease(plan('b2'));
      broken = true;
      // Past both deadlines: the deadline's reading is what throws of b1.
      now = at(61);
      await driver.tick();
      const left = store.expiredLeases(now).map(({ attemptKey: key }) => key);
      assert.ok(left.includes(sick), 'its lease stays');
      assert.ok(!left.includes(well), "the other batch's goes");
      assert.equal(laneOf(driver, 'b2')?.kind, 'stuck');
      broken = false;
      await driver.tick();
      assert.equal(laneOf(driver, 'b1')?.kind, 'stuck');
      assert.deepStrictEqual(store.expiredLeases(now), []);
    });

    it('a lost attempt whose lose throws keeps its lease for the next tick', async () => {
      let refuses = true;
      const unreadable: Recipe = {
        ...pint,
        mayRetry: (batch, stepId) => {
          if (refuses) throw boom;
          return pint.mayRetry(batch, stepId);
        },
      };
      const those = fakeRecipes({ pint, unreadable });
      const log = createCommandLog({ store, recipes: those });
      const route = (batchId: string, recipe: string) => {
        const issue = Number(batchId.slice(1));
        log.issue({ kind: 'order', batchId, order: { issue } }, now);
        log.issue({ kind: 'route', batchId, recipe, reason: 'label', source: 'label' }, now);
      };
      route('b1', 'unreadable');
      route('b2', 'pint');
      const driver = await open({ recipes: those, takes: () => false });
      startedBefore(plan('b1'));
      startedBefore(plan('b2'));
      const sick = expiredLease(plan('b1'));
      const well = expiredLease(plan('b2'));
      await driver.tick();
      const left = store.expiredLeases(now).map(({ attemptKey: key }) => key);
      assert.deepStrictEqual(left, [sick]);
      assert.ok(!left.includes(well));
      assert.ok(notices.some((notice) => notice.kind === 'command_failed'));
      refuses = false;
      await driver.tick();
      assert.deepStrictEqual(store.expiredLeases(now), []);
      const scheduled = driver.state().batches.get('b1')?.steps.get('plan')?.attempts.size;
      assert.equal(scheduled, 2, 'lost, and retried');
    });

    it("says nothing of another driver's batch that throws in its supervisor (regression test)", async () => {
      order('b1', 'bad');
      startedBefore(plan('b1'));
      store.withTransaction((tx) =>
        tx.putBatchLease({ batchId: 'b1', owner: 'session', expiresAt: at(5) }),
      );
      const driver = await open();
      stallBroken = true;
      await driver.tick();
      assert.ok(stallsAsked > 0, 'the supervisor read it');
      assert.deepStrictEqual(failures(), []);
    });

    it("says no recovery in the supervisor of a batch that is another driver's by then (regression test)", async () => {
      order('b1', 'bad');
      startedBefore(plan('b1'));
      const driver = await open({ takes: () => false });
      stallBroken = true;
      await driver.tick();
      assert.deepStrictEqual(failures(), [
        { kind: 'batch_failed', batchId: 'b1', pass: 'supervisor' },
      ]);
      store.withTransaction((tx) =>
        tx.putBatchLease({ batchId: 'b1', owner: 'session', expiresAt: at(5) }),
      );
      stallBroken = false;
      notices = [];
      await driver.tick();
      assert.deepStrictEqual(
        notices.filter((notice) => notice.kind === 'batch_recovered'),
        [],
      );
    });

    it('a state-branch stop still rejects the tick (regression test)', async () => {
      const stop = new StateBranchStopError('another engine pushed');
      const driver = await open({
        stateBranch: {
          flush: async () => {
            throw stop;
          },
        },
      });
      await assert.rejects(driver.tick(), (error) => error === stop);
    });

    it('a state-branch stop still rejects the tick when a batch threw in it', async () => {
      const stop = new StateBranchStopError('another engine pushed');
      const { runner } = handRunner();
      order('b1', 'bad');
      const driver = await open({
        runner,
        stateBranch: {
          flush: async () => {
            throw stop;
          },
        },
      });
      await driver.drive();
      broken = true;
      now = at(61);
      await assert.rejects(driver.tick(), (error) => error === stop);
      assert.deepStrictEqual(failures(), [
        { kind: 'batch_failed', batchId: 'b1', pass: 'supervisor' },
      ]);
    });

    it('a lost batch is still lost, with no failure said (regression test)', async () => {
      const { runner, started } = handRunner();
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      store.withTransaction((tx) =>
        tx.putBatchLease({ batchId: 'b1', owner: 'session', expiresAt: at(5) }),
      );
      await driver.tick();
      assert.ok(notices.some((notice) => notice.kind === 'batch_lost'));
      assert.deepStrictEqual(failures(), []);
      assert.deepStrictEqual(started, [plan('b1')]);
    });
  });

  describe('how often it says so', () => {
    const said = () =>
      notices.flatMap((notice) =>
        notice.kind === 'batch_failed'
          ? [`failed ${notice.batchId} ${notice.pass} ${messageOf(notice.error)}`]
          : notice.kind === 'batch_effects_failed'
            ? [`failed ${notice.batchId} effects ${messageOf(notice.error)}`]
            : notice.kind === 'batch_recovered'
              ? [`recovered ${notice.batchId} ${notice.pass}`]
              : [],
      );

    it('a batch that keeps throwing in drive is said once, and again when its message changes', async () => {
      order('b1', 'pint', issueRepo);
      let message = 'one';
      const orderCheck = issueRead(() => {
        throw new Error(message);
      });
      const driver = await open({ orderCheck });
      await driver.tick();
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(said(), [`failed b1 drive ${unread('one')}`]);
      message = 'two';
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(said(), [
        `failed b1 drive ${unread('one')}`,
        `failed b1 drive ${unread('two')}`,
      ]);
    });

    it('says when a batch recovers, once, and says a new failure after it', async () => {
      const { runner } = handRunner();
      order('b1', 'pint', issueRepo);
      let throws = true;
      const orderCheck = issueRead(() => {
        if (throws) throw boom;
      });
      const driver = await open({ runner, orderCheck });
      await driver.tick();
      throws = false;
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(said(), [`failed b1 drive ${unread('boom')}`, 'recovered b1 drive']);
      order('b2', 'pint', issueRepo);
      throws = true;
      await driver.tick();
      assert.deepStrictEqual(said(), [
        `failed b1 drive ${unread('boom')}`,
        'recovered b1 drive',
        `failed b2 drive ${unread('boom')}`,
      ]);
    });

    it('keeps two batches and two passes apart', async () => {
      order('b1', 'pint', issueRepo);
      order('b2', 'pint', issueRepo);
      const orderCheck = issueRead(() => {
        throw boom;
      });
      const effects: DriverEffects = {
        due: (_state, id) => {
          if (id === 'b1') throw boom;
          return [];
        },
        target: { find: async () => undefined, apply: async () => ({}) },
      };
      const driver = await open({ orderCheck, effects });
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(said().sort(), [
        `failed b1 drive ${unread('boom')}`,
        'failed b1 effects boom',
        `failed b2 drive ${unread('boom')}`,
      ]);
    });

    it('says the effects and the supervisor once each, and when each recovers', async () => {
      const { runner } = handRunner();
      order('b1', 'bad');
      let throws = true;
      const effects: DriverEffects = {
        due: () => {
          if (throws) throw boom;
          return [];
        },
        target: { find: async () => undefined, apply: async () => ({}) },
      };
      const driver = await open({ runner, effects });
      await driver.drive();
      broken = true;
      now = at(61);
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(said().sort(), [
        'failed b1 effects boom',
        'failed b1 supervisor boom',
      ]);
      notices = [];
      broken = false;
      throws = false;
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(said().sort(), ['recovered b1 effects', 'recovered b1 supervisor']);
    });

    it('says a run whose stop keeps throwing once, and when it stops', async () => {
      let throws = true;
      const { runner } = handRunner(() => throws);
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      assert.equal(
        intake.issue({ kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' }, now).kind,
        'accepted',
      );
      await driver.tick();
      await driver.tick();
      assert.deepStrictEqual(said(), ['failed b1 runs boom']);
      throws = false;
      await driver.tick();
      assert.deepStrictEqual(said(), ['failed b1 runs boom', 'recovered b1 runs']);
    });

    it('says a run recovered though another driver holds its batch by then', async () => {
      let throws = true;
      const { runner } = handRunner(() => throws);
      order('b1');
      const driver = await open({ runner });
      await driver.drive();
      assert.equal(
        intake.issue({ kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' }, now).kind,
        'accepted',
      );
      await driver.tick();
      assert.deepStrictEqual(said(), ['failed b1 runs boom']);
      store.withTransaction((tx) =>
        tx.putBatchLease({ batchId: 'b1', owner: 'session', expiresAt: at(5) }),
      );
      throws = false;
      await driver.tick();
      assert.deepStrictEqual(said(), ['failed b1 runs boom', 'recovered b1 runs']);
    });

    it('calls a batch that went Stuck after throwing in the drive nothing recovered', async () => {
      order('b1', 'pint', issueRepo);
      const orderCheck = issueRead(() => {
        throw boom;
      });
      const driver = await open({ orderCheck });
      await driver.tick();
      assert.deepStrictEqual(said(), [`failed b1 drive ${unread('boom')}`]);
      now = at(61);
      await driver.tick();
      assert.equal(laneOf(driver, 'b1')?.kind, 'stuck');
      assert.deepStrictEqual(said(), [`failed b1 drive ${unread('boom')}`]);
    });

    it('calls a batch paused after throwing in the drive nothing recovered', async () => {
      order('b1', 'pint', issueRepo);
      const orderCheck = issueRead(() => {
        throw boom;
      });
      const driver = await open({ orderCheck });
      await driver.tick();
      const pause = {
        kind: 'pause',
        order: { issue: 1, repo: issueRepo },
        by: 'ada',
        via: 'terminal',
      } as const;
      assert.equal(intake.issue(pause, now).kind, 'accepted');
      await driver.tick();
      assert.deepStrictEqual(said(), [`failed b1 drive ${unread('boom')}`]);
    });

    it("says no recovery of the effects of a batch that is another driver's by then (regression test)", async () => {
      order('b1');
      let throws = true;
      const effects: DriverEffects = {
        due: () => {
          if (throws) throw boom;
          return [];
        },
        target: { find: async () => undefined, apply: async () => ({}) },
      };
      const driver = await open({ effects });
      await driver.applyEffects();
      assert.deepStrictEqual(said(), ['failed b1 effects boom']);
      store.withTransaction((tx) =>
        tx.putBatchLease({ batchId: 'b1', owner: 'session', expiresAt: at(5) }),
      );
      throws = false;
      await driver.applyEffects();
      assert.deepStrictEqual(said(), ['failed b1 effects boom']);
    });

    it("says no recovery of the cleanup of a batch that is another driver's by then (regression test)", async () => {
      order('b1');
      let reads = Number.NEGATIVE_INFINITY;
      const faulty: EventStore = {
        ...store,
        currentLeases: (when) => {
          if (++reads === 2) throw boom;
          return store.currentLeases(when);
        },
      };
      const clean = async () => ({ done: [], kept: [], failed: [] });
      const driver = await open({ store: faulty, alsoCleans: [{ root: 'settings', clean }] });
      assert.equal(
        intake.issue({ kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' }, now).kind,
        'accepted',
      );
      reads = 0;
      await driver.drive();
      await driver.cleaning();
      assert.deepStrictEqual(said(), ['failed b1 cleanup boom']);
      store.withTransaction((tx) =>
        tx.putBatchLease({ batchId: 'b1', owner: 'session', expiresAt: at(5) }),
      );
      await driver.drive();
      await driver.cleaning();
      assert.deepStrictEqual(said(), ['failed b1 cleanup boom']);
    });

    it('calls nothing recovered in a tick that rejected before its supervisor read the batch (regression test)', async () => {
      const { runner } = handRunner();
      order('b1', 'bad');
      const storeBroke = new Error('the store broke');
      let fail = false;
      const faulty: EventStore = {
        ...store,
        batchesPastDeadline: (when) => {
          if (fail) throw storeBroke;
          return store.batchesPastDeadline(when);
        },
      };
      const driver = await open({ store: faulty, runner });
      await driver.drive();
      broken = true;
      now = at(61);
      await driver.tick();
      broken = false;
      fail = true;
      await assert.rejects(driver.tick(), (error) => error === storeBroke);
      assert.deepStrictEqual(said(), ['failed b1 supervisor boom']);
    });

    it("says nothing recovered of a batch that is another driver's by then (regression test)", async () => {
      order('b1', 'pint', issueRepo);
      let throws = true;
      const orderCheck = issueRead(() => {
        if (throws) throw boom;
      });
      const driver = await open({ orderCheck });
      await driver.drive();
      assert.deepStrictEqual(said(), [`failed b1 drive ${unread('boom')}`]);
      store.withTransaction((tx) =>
        tx.putBatchLease({ batchId: 'b1', owner: 'session', expiresAt: at(5) }),
      );
      throws = false;
      await driver.drive();
      assert.deepStrictEqual(said(), [`failed b1 drive ${unread('boom')}`]);
    });

    it('says a cleanup that keeps throwing once, as its own pass, and when it recovers (regression test)', async () => {
      order('b1');
      // The second read of the leases in a drive is the cleanup's first, of the ended batch.
      let reads = Number.NEGATIVE_INFINITY;
      let throws = true;
      const faulty: EventStore = {
        ...store,
        currentLeases: (when) => {
          if (throws && ++reads === 2) throw boom;
          return store.currentLeases(when);
        },
      };
      const clean = async () => ({ done: [], kept: [], failed: [] });
      const driver = await open({ store: faulty, alsoCleans: [{ root: 'settings', clean }] });
      assert.equal(
        intake.issue({ kind: 'cancel', batchId: 'b1', by: 'ada', via: 'terminal' }, now).kind,
        'accepted',
      );
      reads = 0;
      await driver.drive();
      await driver.cleaning();
      reads = 0;
      await driver.drive();
      await driver.cleaning();
      assert.deepStrictEqual(said(), ['failed b1 cleanup boom']);
      throws = false;
      await driver.drive();
      await driver.cleaning();
      assert.deepStrictEqual(said(), ['failed b1 cleanup boom', 'recovered b1 cleanup']);
    });

    it('says no batch failed of an end whose tip cannot be read, since its attempt ends as a failure (#1754)', async () => {
      const { runner, end } = handRunner();
      order('b1');
      order('b2');
      // The tip of a branch, read when its attempt ends, cannot be read.
      const manager = fakeWorktrees();
      const worktrees = [
        {
          repo: 'acme/api',
          base: 'origin/main',
          manager: {
            ...manager,
            tip: async (): Promise<string> => {
              throw boom;
            },
          },
          merge: {} as BaseMerge,
        },
      ];
      const driver = await open({ runner, worktrees });
      await driver.drive();
      end(plan('b1'));
      await driver.drive();
      end(plan('b2'));
      await driver.drive();
      for (const batchId of ['b1', 'b2']) {
        assert.equal(planEnds(batchId)[0]?.outcome.kind, 'failed', `${batchId}'s end is recorded`);
      }
      assert.deepStrictEqual(
        said().filter((line) => line.startsWith('failed')),
        [],
      );
      assert.ok(!said().some((line) => line.startsWith('recovered')));
    });
  });

  describe('in the effects', () => {
    let thrown = 0;
    const throwingFor = (batchId: string): DriverEffects => ({
      due: (_state, id) => {
        if (id === batchId) {
          thrown++;
          throw boom;
        }
        return [];
      },
      target: {
        find: async () => undefined,
        apply: async () => ({}),
      },
    });

    it('a driver that does not take the batch says nothing of its effects', async () => {
      order('b1');
      const driver = await open({ takes: () => false, effects: throwingFor('b1') });
      thrown = 0;
      await driver.tick();
      assert.ok(thrown > 0, 'its effects threw');
      assert.deepStrictEqual(failures(), []);
    });

    it('a driver says nothing of the effects of a batch another driver holds', async () => {
      order('b1');
      store.withTransaction((tx) =>
        tx.putBatchLease({ batchId: 'b1', owner: 'session', expiresAt: at(5) }),
      );
      const driver = await open({ effects: throwingFor('b1') });
      thrown = 0;
      await driver.applyEffects();
      assert.ok(thrown > 0, 'its effects threw');
      assert.deepStrictEqual(failures(), []);
    });

    it('a driver reports the effects of a batch it takes (regression test)', async () => {
      order('b1');
      const driver = await open({ effects: throwingFor('b1') });
      await driver.applyEffects();
      assert.deepStrictEqual(failures(), [{ kind: 'batch_effects_failed', batchId: 'b1' }]);
    });
  });
});
