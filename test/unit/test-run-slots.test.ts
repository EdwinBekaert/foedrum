// The slot a brewer's own test run holds under the Brewery's cap on check steps (ADR 1788): the lock
// file it takes in the work root, and its wait for a free slot. Real lock files in a temp
// directory; no process starts and no timer runs.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { checkSlots, mayStartTestRun } from '../../src/engine/check-slots.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  awaitTestRunSlot,
  lockTestRun,
  type TestRunLock,
  testRunsHeld,
} from '../../src/engine/test-run-slots.ts';
import { removeTree } from '../../src/platform/remove.ts';
import { checkRecipes, stepBatch } from '../helpers/check-batches.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 11, 12, minute));
const later = at(30).toISOString();

describe("a brewer's test run holds a check slot with a lock (ADR 1788)", () => {
  let workRoot: TempDir;
  let held: TestRunLock[];
  beforeEach(() => {
    workRoot = makeTempDir('test-run-slots');
    held = [];
  });
  afterEach(() => {
    for (const lock of held) lock.release();
    removeTree(workRoot.path);
  });
  const take = (owner: string): TestRunLock => {
    const lock = lockTestRun(workRoot.path, { owner });
    held.push(lock);
    return lock;
  };

  it('counts none in a work root where no run ever took a slot', () => {
    assert.equal(testRunsHeld(workRoot.path), 0);
  });

  it('counts each run that holds its lock', () => {
    take('cellarman-91-1-1');
    take('gauger-92-1-1');
    assert.equal(testRunsHeld(workRoot.path), 2);
  });

  it('counts a run no more once it releases its slot, and releases it once', () => {
    const lock = take('cellarman-91-1-1');
    take('gauger-92-1-1');
    lock.release();
    lock.release();
    assert.equal(lock.held, false);
    assert.equal(testRunsHeld(workRoot.path), 1);
  });

  it('holds its lock until it is released', () => {
    const lock = take('cellarman-91-1-1');
    assert.equal(lock.held, true);
    assert.equal(lock.owner, 'cellarman-91-1-1');
  });

  it('frees its slot and raises no error when its lock file cannot be removed', () => {
    const lock = lockTestRun(workRoot.path, {
      owner: 'cellarman-91-1-1',
      remove: () => {
        throw Object.assign(new Error('file in use'), { code: 'EPERM' });
      },
    });
    lock.release();
    assert.equal(lock.held, false);
    // The file stays, and no process holds it: the next look counts the slot as free.
    assert.equal(testRunsHeld(workRoot.path), 0);
  });

  it('refuses an owner that is more than one path segment', () => {
    assert.throws(() => lockTestRun(workRoot.path, { owner: '../escape' }), /path segment/);
  });
});

describe("a brewer's test run waits for a check slot (ADR 1788)", () => {
  // The slots of a cap of one; b1's check holds it in `busy`, and has ended in `free`.
  const slots = checkSlots(checkRecipes, 1) ?? assert.fail('a cap of 1');
  const busy = fold(stepBatch('b1', { deadlineAt: later, startedAt: at(0).toISOString() }));
  const free = fold(stepBatch('b1', { deadlineAt: later }));

  /** A clock that only `sleep` moves, and the sleeps it was asked for. */
  const clock = (start: Date) => {
    let time = start.getTime();
    const sleeps: number[] = [];
    return {
      sleeps,
      now: () => new Date(time),
      sleep: async (ms: number) => {
        sleeps.push(ms);
        time += ms;
      },
    };
  };

  it('waits while a check step holds the one slot of a cap of one, and starts once it is free', async () => {
    let state = busy;
    const { sleeps, now, sleep } = clock(at(1));
    await awaitTestRunSlot({
      mayStart: () => mayStartTestRun(state, slots),
      sleep: async (ms) => {
        await sleep(ms);
        // The check step ends while the run waits.
        if (sleeps.length === 3) state = free;
      },
      now,
      deadlineAt: at(20),
      pollMs: 1_000,
    });
    assert.deepEqual(sleeps, [1_000, 1_000, 1_000]);
  });

  it('starts at once, with no wait, when a slot is free', async () => {
    const { sleeps, now, sleep } = clock(at(1));
    await awaitTestRunSlot({
      mayStart: () => mayStartTestRun(free, slots),
      sleep,
      now,
      deadlineAt: at(20),
      pollMs: 1_000,
    });
    assert.deepEqual(sleeps, []);
  });

  it('looks at the slots again after each wait, not once', async () => {
    const { now, sleep } = clock(at(1));
    let looks = 0;
    await awaitTestRunSlot({
      mayStart: () => ++looks === 4,
      sleep,
      now,
      deadlineAt: at(20),
      pollMs: 500,
    });
    assert.equal(looks, 4);
  });

  it('gives up at its deadline with an error that says it waited for a check slot', async () => {
    const { sleeps, now, sleep } = clock(at(1));
    await assert.rejects(
      awaitTestRunSlot({
        mayStart: () => mayStartTestRun(busy, slots),
        sleep,
        now,
        deadlineAt: at(2),
        pollMs: 10_000,
      }),
      /waited for a check slot until 2026-12-11T12:02:00\.000Z/,
    );
    // The wait stops at the deadline: a minute of 10 s polls, and none past it.
    assert.ok(sleeps.length <= 6, `${sleeps.length} sleeps`);
    assert.ok(sleeps.length >= 1, 'it waited before it gave up');
  });

  it('gives up at once when its deadline has already passed and no slot is free', async () => {
    const { sleeps, now, sleep } = clock(at(5));
    await assert.rejects(
      awaitTestRunSlot({
        mayStart: () => false,
        sleep,
        now,
        deadlineAt: at(2),
        pollMs: 1_000,
      }),
      /waited for a check slot/,
    );
    assert.deepEqual(sleeps, []);
  });
});
