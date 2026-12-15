// The schedule takes the newest issue by its time, wherever the code host lists it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createRackSchedule,
  type LearningIssue,
  type RackIssue,
} from '../../src/engine/rack-schedule.ts';
import { fakeRecipe } from '../helpers/fake-recipes.ts';

const DAY = 86_400_000;
const t0 = new Date('2026-10-15T12:00:00.000Z');
const before = (ageMs: number): string => new Date(t0.getTime() - ageMs).toISOString();
const learningIssue = (number: number, ageMs: number): LearningIssue => ({
  number,
  state: 'open',
  created: before(ageMs),
});

/** One poll over the issues as listed; the numbers asked about, and the titles opened. */
const poll = async (racks: readonly RackIssue[], learnings: readonly LearningIssue[]) => {
  const asked: number[] = [];
  const opened: string[] = [];
  const schedule = createRackSchedule({
    issues: {
      list: async () => racks,
      open: async () => {
        opened.push('rack');
        return 43;
      },
    },
    learning: {
      list: async () => learnings,
      open: async () => {
        opened.push('learning');
        return 42;
      },
    },
    asked: (issue) => {
      asked.push(issue);
      return issue === 5;
    },
    rack: fakeRecipe({ steps: ['archive'], actions: { archive: 'archive' } }),
    clock: () => t0,
    signal: new AbortController().signal,
    opened: () => {},
    failed: (error) => {
      throw error;
    },
    // What the built-in 4-weekly timer read: the schedules of foedrum.jsonc open the learning issue
    // now (#1893), so the rack schedule ignores them.
    ...{ oldest: () => undefined, openedLearning: () => {} },
  });
  schedule.poll();
  await schedule.settled();
  return { asked, opened };
};

describe('the rack schedule with the newest issue listed first', () => {
  it('asks of the newest learning issue when an older one is listed after it', async () => {
    const { asked, opened } = await poll(
      [],
      [learningIssue(5, 2 * DAY), learningIssue(4, 60 * DAY)],
    );
    assert.deepStrictEqual(asked, [5]);
    assert.deepStrictEqual(opened, ['rack']);
  });

  it('compares the learning issue with the newest rack issue, listed after an older one', async () => {
    // The newest rack issue (2 days old) is listed last, the learning issue (10 days) is newer than
    // the older one: the rack issue ends the cycle, so nothing opens though the learning batch asked.
    const { asked, opened } = await poll(
      [
        { state: 'closed', created: before(40 * DAY) },
        { state: 'closed', created: before(2 * DAY) },
      ],
      [learningIssue(5, 10 * DAY)],
    );
    assert.deepStrictEqual(asked, []);
    assert.deepStrictEqual(opened, []);
  });

  it('counts a learning issue opened at the very time of the newest rack issue as a cycle ended', async () => {
    // Both opened 10 days ago, and the learning batch asked: the rack issue answers that learning
    // issue, so nothing opens and the batch is not even asked.
    const { asked, opened } = await poll(
      [{ state: 'closed', created: before(10 * DAY) }],
      [learningIssue(5, 10 * DAY)],
    );
    assert.deepStrictEqual(asked, []);
    assert.deepStrictEqual(opened, []);
  });

  it('opens the rack issue when the learning issue is a moment newer than the newest rack issue', async () => {
    const { asked, opened } = await poll(
      [{ state: 'closed', created: before(10 * DAY + 1000) }],
      [learningIssue(5, 10 * DAY)],
    );
    assert.deepStrictEqual(asked, [5]);
    assert.deepStrictEqual(opened, ['rack']);
  });
});
