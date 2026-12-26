// An entry that runs after another when both are due in one read, and the answers to the evaluation
// stop after evaluationRecipe changed. All in memory.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateStep } from '../../src/engine/evaluate-text.ts';
import {
  createSchedules,
  type Schedule,
  type ScheduleIssue,
  scheduleText,
} from '../../src/engine/schedules.ts';

describe('a read in which an entry and the one it runs after are both due', () => {
  const repitch: Schedule = { recipe: 'repitch', every: '28d' };
  const rack: Schedule = { recipe: 'rack', every: '28d', after: 'repitch' };

  /** One read over a learning issue 60 days old and closed: the recipes it opened an issue for. */
  const openedBy = async (schedules: readonly Schedule[]): Promise<string[]> => {
    const now = new Date('2026-12-15T10:00:00.000Z');
    const released: ScheduleIssue = {
      number: 1,
      title: scheduleText(repitch).title,
      state: 'closed',
      created: '2026-10-16T10:00:00.000Z',
    };
    const opened: string[] = [];
    const poller = createSchedules({
      schedules,
      issues: {
        list: async (label) => (label === 'recipe:repitch' ? [released] : []),
        open: async () => 2,
      },
      clock: () => now,
      zone: 'UTC',
      signal: new AbortController().signal,
      asked: () => false,
      opened: (schedule) => opened.push(schedule.recipe),
      failed: (error) => assert.fail(String(error)),
    });
    poller.poll();
    await poller.settled();
    return opened;
  };

  it('holds the later entry for the issue just opened, listed after the earlier one', async () => {
    assert.deepEqual(await openedBy([repitch, rack]), ['repitch']);
  });

  it('holds the later entry for the issue just opened, listed before the earlier one', async () => {
    assert.deepEqual(await openedBy([rack, repitch]), ['repitch']);
  });

  it('opens each once, without end, when entries wait for each other', async () => {
    const first: Schedule = { recipe: 'first', every: '28d', after: 'second' };
    const second: Schedule = { recipe: 'second', every: '28d', after: 'first' };
    assert.deepEqual(await openedBy([first, second]), []);
  });
});

describe('the answers to the evaluation stop once evaluationRecipe changed', () => {
  const changed = ['defaults/lenses/diff/correctness.md', 'src/engine/route.ts'];

  /** What a person answered the stop that named `split-batch`. */
  const answersTo = (choice: string, needing: readonly string[] = []) => {
    const step = evaluateStep(changed, undefined, needing);
    assert.equal(step.kind, 'ask');
    return step.kind === 'ask'
      ? step.questions.map(({ q }, at) => ({ q, answer: at === 0 ? choice : 'yes' }))
      : [];
  };

  it('keeps an answer of evaluate, and of no', () => {
    assert.equal(evaluateStep(changed, answersTo('evaluate'), [], 'house-split').kind, 'evaluate');
    assert.equal(evaluateStep(changed, answersTo('no'), [], 'house-split').kind, 'proceed');
  });

  it('asks again when the text that needs the code of the change is another', () => {
    const needing = [changed[0] ?? ''];
    assert.equal(evaluateStep(changed, answersTo('no'), needing, 'house-split').kind, 'ask');
    assert.equal(evaluateStep(changed, answersTo('no', needing), [], 'house-split').kind, 'ask');
  });
});
