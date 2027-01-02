// What the driver's cleanup beside the tick does when the process stops, when a lease keeps a
// worktree and when a cleanup fails (#345): `cleaning(true)` and `close` end the run after the batch
// under way and leave the rest to the next start's repair, a batch cleaned while its lease was alive
// is cleaned again only after its own cleanup ended, and a batch another driver holds says no failure.
// In-memory store, a runner the test ends by hand, and a manager whose cleanups a test holds.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import {
  type Driver,
  type DriverNotice,
  type DriverOptions,
  openDriver,
} from '../../src/engine/driver.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { type FakeWorktrees, fakeWorktrees } from '../helpers/fake-worktrees.ts';

const t0 = new Date('2026-12-12T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'] }) });

/** Attempts that run until the driver stops them. */
const runner: BrewerRunner = {
  start: (_start: AttemptStart) => {
    let end: (end: AttemptEnd) => void = () => {};
    return {
      ended: new Promise<AttemptEnd>((resolve) => {
        end = resolve;
      }),
      stop: () => end({ ending: { kind: 'cancelled' } }),
    };
  },
  progress: () => ({ lastProgressAt: t0, turnsWithoutProgress: 0 }),
};

/** Holds the cleanup of each batch of `manager` until `release`, and says which batches began one. */
const heldCleanups = (manager: FakeWorktrees) => {
  const clean = manager.clean.bind(manager);
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const begun: string[] = [];
  manager.clean = async (claims, scope) => {
    const batchId = scope?.batchId;
    if (batchId === undefined) return clean(claims, scope);
    begun.push(batchId);
    await gate;
    return clean(claims, scope);
  };
  return { begun, release: () => release() };
};

describe('openDriver: the cleanup beside the tick at a stop, a lease and a failure (#345)', () => {
  let store: EventStore;
  let now: Date;
  let intake: CommandLog;
  let notices: DriverNotice[];
  const drivers: Driver[] = [];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    now = t0;
    intake = createCommandLog({ store, recipes });
    notices = [];
  });
  afterEach(() => {
    for (const driver of drivers.splice(0)) driver.close();
    store.close();
  });

  const order = (batchId: string): void => {
    const issue = Number(batchId.slice(1));
    assert.equal(intake.issue({ kind: 'order', batchId, order: { issue } }, now).kind, 'accepted');
    const route = {
      kind: 'route',
      batchId,
      recipe: 'pint',
      reason: 'label',
      source: 'label',
    } as const;
    assert.equal(intake.issue(route, now).kind, 'accepted');
  };
  const cancel = (batchId: string): void => {
    const cancelled = intake.issue({ kind: 'cancel', batchId, by: 'ada', via: 'terminal' }, now);
    assert.equal(cancelled.kind, 'accepted');
  };
  const open = async (manager: FakeWorktrees, options: Partial<DriverOptions> = {}) => {
    const driver = await openDriver({
      store,
      runner,
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      report: (notice) => notices.push(notice),
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager }],
      ...options,
    });
    drivers.push(driver);
    return driver;
  };
  const cleanedBatches = (): string[] =>
    notices.flatMap((notice) => (notice.kind === 'cleaned' ? [notice.batchId] : []));
  const failedBatches = (): string[] =>
    notices.flatMap((notice) => (notice.kind === 'batch_failed' ? [notice.batchId] : []));

  /** Two batches ended while the cleanup of the first is held: the run waits on b1. */
  const twoEnded = async (manager: FakeWorktrees) => {
    const held = heldCleanups(manager);
    order('b1');
    order('b2');
    const driver = await open(manager);
    await driver.drive();
    cancel('b1');
    cancel('b2');
    await driver.drive();
    assert.deepStrictEqual(held.begun, ['b1']);
    return { driver, held };
  };

  it('ends the run after the batch under way, and leaves the others, when the driver is closed', async () => {
    const { driver, held } = await twoEnded(fakeWorktrees());
    driver.close();
    drivers.splice(0);
    held.release();
    await driver.cleaning();
    assert.deepStrictEqual(held.begun, ['b1']);
    assert.deepStrictEqual(cleanedBatches(), ['b1']);
  });

  it('ends the run after the batch under way, and leaves the others, when `cleaning` is told to leave the rest', async () => {
    const { driver, held } = await twoEnded(fakeWorktrees());
    const waiting = driver.cleaning(true);
    held.release();
    await waiting;
    assert.deepStrictEqual(held.begun, ['b1']);
    assert.deepStrictEqual(cleanedBatches(), ['b1']);
  });

  it('cleans a batch again after its own cleanup ended when its lease expired meanwhile, not before', async () => {
    const manager = fakeWorktrees();
    const held = heldCleanups(manager);
    order('b1');
    const driver = await open(manager);
    await driver.drive();
    cancel('b1');
    // The cleanup reads the live lease of plan#1, keeps its worktree, and is held.
    await driver.drive();
    assert.deepStrictEqual(held.begun, ['b1']);
    // The lease expires while it runs: the drives meanwhile hand the batch over no second time.
    now = new Date(t0.getTime() + DAY);
    await driver.drive();
    held.release();
    await driver.cleaning();
    assert.deepStrictEqual(held.begun, ['b1']);
    // The next drive finds the lease gone, and cleans the worktree it kept.
    await driver.drive();
    await driver.cleaning();
    assert.deepStrictEqual(held.begun, ['b1', 'b1']);
    assert.deepStrictEqual(cleanedBatches(), ['b1', 'b1']);
  });

  describe('a cleanup that throws', () => {
    /**
     * A store whose second read of the leases once armed, which is the cleanup's own in the first
     * drive after it, throws.
     */
    const faulty = () => {
      let reads = Number.NEGATIVE_INFINITY;
      const wrapped: EventStore = {
        ...store,
        currentLeases: (when) => {
          if (++reads === 2) throw new Error('lease read failed');
          return store.currentLeases(when);
        },
      };
      return {
        wrapped,
        arm: () => {
          reads = 0;
        },
        reads: () => reads,
      };
    };

    it('says its failure, and says the batch recovered once a later drive cleaned it', async () => {
      const { wrapped, arm } = faulty();
      order('b1');
      const driver = await open(fakeWorktrees(), { store: wrapped });
      cancel('b1');
      arm();
      await driver.drive();
      await driver.cleaning();
      assert.deepStrictEqual(failedBatches(), ['b1']);
      await driver.drive();
      await driver.cleaning();
      assert.deepStrictEqual(cleanedBatches(), ['b1']);
      assert.deepStrictEqual(
        notices.filter((notice) => notice.kind === 'batch_recovered'),
        [{ kind: 'batch_recovered', batchId: 'b1', pass: 'cleanup' }],
      );
    });

    it('says the batch recovered once it is cleaned while it waits for its files', async () => {
      const { wrapped, arm } = faulty();
      let waits = false;
      order('b1');
      const driver = await open(fakeWorktrees(), {
        store: wrapped,
        holds: () => !waits,
        waiting: {
          waits: () => waits,
          effects: {
            due: () => [],
            target: { find: async () => undefined, apply: async () => null },
          },
        },
      });
      cancel('b1');
      arm();
      await driver.drive();
      await driver.cleaning();
      assert.deepStrictEqual(failedBatches(), ['b1']);
      waits = true;
      await driver.drive();
      await driver.cleaning();
      assert.deepStrictEqual(cleanedBatches(), ['b1']);
      assert.deepStrictEqual(
        notices.filter((notice) => notice.kind === 'batch_recovered'),
        [{ kind: 'batch_recovered', batchId: 'b1', pass: 'cleanup' }],
      );
    });

    it('says nothing of a batch another driver holds', async () => {
      const { wrapped, arm, reads } = faulty();
      order('b1');
      const driver = await open(fakeWorktrees(), { store: wrapped, holds: () => false });
      cancel('b1');
      arm();
      await driver.drive();
      await driver.cleaning();
      assert.ok(reads() >= 2, 'the cleanup read the leases, and threw');
      assert.deepStrictEqual(failedBatches(), []);
      assert.deepStrictEqual(cleanedBatches(), []);
    });
  });
});
