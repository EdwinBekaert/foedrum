// What serve's two hourly reads, the schedules' and the rack issue's, count their hour from: when
// the last read began. A read is held by a promise the test settles, and the clock is a variable.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createRackSchedule } from '../../src/engine/rack-schedule.ts';
import { createSchedules } from '../../src/engine/schedules.ts';
import { fakeRecipe } from '../helpers/fake-recipes.ts';

const HOUR = 3_600_000;

/** A read that answers once `release` is called, and how many began. */
const heldRead = () => {
  let release = (): void => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  let began = 0;
  return {
    release: () => release(),
    began: () => began,
    read: async (): Promise<readonly never[]> => {
      began += 1;
      await hold;
      return [];
    },
  };
};

/** Polls once, ends that read past the hour, and polls again at once: how many reads began. */
const afterASlowRead = async (
  create: (
    read: () => Promise<readonly never[]>,
    clock: () => Date,
  ) => { poll(): void; settled(): Promise<void> },
): Promise<number> => {
  const held = heldRead();
  let now = new Date('2026-12-15T10:00:00.000Z');
  const schedule = create(held.read, () => now);
  schedule.poll();
  now = new Date(now.getTime() + 2 * HOUR);
  held.release();
  await schedule.settled();
  schedule.poll();
  await schedule.settled();
  return held.began();
};

describe('the hourly read counts its hour from when the last read began', () => {
  it("reads the schedules' issues at the next poll after a read that took over an hour: regression test", async () => {
    const reads = await afterASlowRead((list, clock) =>
      createSchedules({
        schedules: [{ recipe: 'stocktake', every: '7d' }],
        issues: { list, open: async () => 1 },
        clock,
        zone: 'UTC',
        signal: new AbortController().signal,
        opened: () => {},
        failed: (error) => assert.fail(String(error)),
      }),
    );
    assert.equal(reads, 2);
  });

  it('reads the rack issues at the next poll after a read that took over an hour: regression test', async () => {
    const reads = await afterASlowRead((list, clock) =>
      createRackSchedule({
        issues: { list, open: async () => 1 },
        learning: { list: async () => [] },
        asked: () => false,
        rack: fakeRecipe({ steps: ['archive'], actions: { archive: 'archive' } }),
        clock,
        signal: new AbortController().signal,
        opened: () => {},
        failed: (error) => assert.fail(String(error)),
      }),
    );
    assert.equal(reads, 2);
  });
});
