// An attempt start fetches once (#345): the base merge before the last check merges the tip the
// fetch of the worktree's `create` left in the clone (`baseTip` of the manager), not a tip it
// fetches a second time through the push. In-memory store, a runner the test ends by hand, and
// fakes of the manager and the merge that record what the driver asks of them.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type AttemptRef, attemptKey } from '../../src/engine/attempt-key.ts';
import { type BaseMerge, baseMergeKey } from '../../src/engine/base-merge.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { type Driver, openDriver } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { defaultLimits } from '../helpers/brewing.ts';
import { fakeLock } from '../helpers/fake-lock.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { FAKE_COMMIT, fakeWorktrees } from '../helpers/fake-worktrees.ts';

const t0 = new Date('2026-12-12T12:00:00.000Z');
const BASE = 'b'.repeat(40);
const FETCHED = 'd'.repeat(40);
const MERGED = 'c'.repeat(40);
const implement: AttemptRef = { batchId: 'b1', stepId: 'implement', attempt: 1 };
const green: AttemptRef = { batchId: 'b1', stepId: 'green', attempt: 1 };
const greenPath = join('work', 'acme.app', 'attempts', 'b1', 'green', '1');
// Its green check merges the base first.
const recipes = fakeRecipes({
  nip: fakeRecipe({
    steps: ['implement', 'green', 'open'],
    actions: { open: 'openPullRequest' },
    merges: ['green'],
    pullRequests: [],
  }),
});

/** Attempts that run until the test ends them. */
const handRunner = () => {
  const running = new Map<string, (end: AttemptEnd) => void>();
  const started: AttemptRef[] = [];
  const runner: BrewerRunner = {
    start: ({ ref }: AttemptStart) => {
      started.push(ref);
      const key = attemptKey.encode(ref);
      return {
        ended: new Promise<AttemptEnd>((resolve) => running.set(key, resolve)),
        stop: () => {},
      };
    },
    progress: () => undefined,
  };
  const end = (ref: AttemptRef): void => {
    const resolve = running.get(attemptKey.encode(ref));
    assert.ok(resolve, 'the attempt runs');
    resolve({
      ending: { kind: 'succeeded', output: { status: 'done', summary: 'Done', assumptions: [] } },
    });
  };
  return { runner, started, end };
};

/**
 * A merge whose push fetches the base at BASE and records each fetch in `calls`, as the worktree
 * merges record theirs; the worktree is at FAKE_COMMIT until it merges.
 */
const fakeMerge = () => {
  const calls: string[] = [];
  let head = FAKE_COMMIT;
  const merge: BaseMerge = {
    base: 'main',
    push: {
      baseTip: async (base) => {
        calls.push(`fetch ${base}`);
        return BASE;
      },
      isAncestor: async (commit, of) => commit === of,
    },
    worktree: {
      head: async () => head,
      parents: async (_path, commit) => (commit === MERGED ? [FAKE_COMMIT, FETCHED] : []),
      abort: async () => {
        calls.push('abort');
      },
      pending: async () => undefined,
      dirty: async () => false,
      merge: async (path, commit, message) => {
        calls.push(`merge ${commit} into ${path}: ${message}`);
        head = MERGED;
        return { kind: 'merged', commit: MERGED };
      },
    },
  };
  return { merge, calls };
};

describe('openDriver: the base merge of an attempt start fetches the base no second time (#345)', () => {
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

  /** Brews batch b1 of nip up to the start of green, whose merge the manager and `merge` serve. */
  const brewToGreen = async (manager: ReturnType<typeof fakeWorktrees>, merge: BaseMerge) => {
    assert.equal(
      intake.issue({ kind: 'order', batchId: 'b1', order: { issue: 1 } }, now).kind,
      'accepted',
    );
    const route = { kind: 'route', batchId: 'b1', recipe: 'nip', reason: 'label' } as const;
    assert.equal(intake.issue({ ...route, source: 'label' }, now).kind, 'accepted');
    const hand = handRunner();
    const driver = await openDriver({
      store,
      runner: hand.runner,
      recipes,
      clock: () => now,
      lock: () => fakeLock('cellar'),
      takes: () => true,
      stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
      limits: () => defaultLimits,
      worktrees: [{ repo: 'acme/app', base: 'origin/main', manager, merge }],
    });
    drivers.push(driver);
    await driver.drive();
    assert.deepStrictEqual(hand.started, [implement]);
    hand.end(implement);
    await driver.drive();
    return { driver, hand };
  };
  const ledgerOf = (driver: Driver) =>
    driver.state().effects.get(effectKey.encode(baseMergeKey(green)));
  const greenOutcome = (driver: Driver) => {
    const attempt = driver.state().batches.get('b1')?.steps.get('green')?.attempts.get(1);
    return attempt?.phase === 'finished' ? attempt.outcome : undefined;
  };
  /**
   * A manager whose clone has the base at what `tip` answers, and the list of what the driver asks
   * of it, in order: each make of a worktree and each tip it reads.
   */
  const managerAt = (tip: () => string) => {
    const asked: string[] = [];
    const manager = fakeWorktrees({
      baseTip: (base) => {
        asked.push(`baseTip ${base}`);
        return tip();
      },
    });
    const create = manager.create.bind(manager);
    manager.create = async (ref, base) => {
      asked.push(`create ${ref.stepId}`);
      return create(ref, base);
    };
    return { manager, asked };
  };

  it("merges the tip the fetch of create left, read from the manager after green's worktree was made, and fetches no second time", async () => {
    const { manager, asked } = managerAt(() => FETCHED);
    const { merge, calls } = fakeMerge();
    const { driver, hand } = await brewToGreen(manager, merge);
    assert.deepStrictEqual(hand.started, [implement, green]);
    // Only the step that merges the base reads the tip, once, of the repository's base.
    assert.deepStrictEqual(asked, ['create implement', 'create green', 'baseTip origin/main']);
    assert.deepStrictEqual(calls, [
      'abort',
      `merge ${FETCHED} into ${greenPath}: Merge main before green`,
    ]);
    assert.deepStrictEqual(ledgerOf(driver), { base: FETCHED, merged: MERGED });
  });

  it('finds the merge a killed run made against that tip, with no fetch either', async () => {
    const { manager } = managerAt(() => FETCHED);
    const { merge, calls } = fakeMerge();
    merge.worktree.head = async () => MERGED;
    const { driver, hand } = await brewToGreen(manager, merge);
    assert.deepStrictEqual(hand.started, [implement, green]);
    assert.deepStrictEqual(calls, []);
    assert.deepStrictEqual(ledgerOf(driver), { base: FETCHED, merged: MERGED });
  });

  it('fails the attempt retryably, recording no merge, when the manager cannot read the tip', async () => {
    const { manager } = managerAt(() => {
      throw new Error('fatal: bad revision origin/main');
    });
    const { merge, calls } = fakeMerge();
    const { driver, hand } = await brewToGreen(manager, merge);
    assert.deepStrictEqual(hand.started, [implement]);
    assert.deepStrictEqual(calls, []);
    assert.equal(ledgerOf(driver), undefined);
    assert.deepStrictEqual(greenOutcome(driver), {
      kind: 'failed',
      retryable: true,
      reason: 'the base could not be merged: fatal: bad revision origin/main',
    });
    assert.deepStrictEqual(store.currentLeases(now), []);
  });

  it('fetches the base through the push, as before, when its manager has no tip to give: regression test', async () => {
    const manager = fakeWorktrees();
    const { merge, calls } = fakeMerge();
    const { driver, hand } = await brewToGreen(manager, merge);
    assert.deepStrictEqual(hand.started, [implement, green]);
    assert.deepStrictEqual(calls, [
      'abort',
      'fetch main',
      `merge ${BASE} into ${greenPath}: Merge main before green`,
    ]);
    assert.deepStrictEqual(ledgerOf(driver), { base: BASE, merged: MERGED });
  });
});
