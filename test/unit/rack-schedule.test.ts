// The learning and rack issues every 4 weeks (ADR 0387), through the schedule alone: it reads the
// rack and the learning issues at its first poll and then at most once an hour. At the 4-weekly
// time, when none is open and the oldest batch, or the newest rack issue, is 28 days old, it opens a
// learning issue; once the newest learning issue's batch has asked its list, it opens the rack
// issue. With no rack issue open, the rack issue also comes when the newest learning issue is closed
// or 28 days old, asked or not: skipping the learning never skips the cleanup. The clock is a
// variable the test moves, the code host a fake: no timer, no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createRackSchedule,
  type LearningIssue,
  type LearningIssues,
  type RackIssue,
  type RackIssues,
  type RackScheduleOptions,
} from '../../src/engine/rack-schedule.ts';
import { fakeRecipe } from '../helpers/fake-recipes.ts';

const DAY = 86_400_000;
const hour = 3_600_000;
const t0 = new Date('2026-10-15T12:00:00.000Z');
const before = (ms: number): string => new Date(t0.getTime() - ms).toISOString();

const rackIssue = (state: 'open' | 'closed', ageMs: number): RackIssue => ({
  state,
  created: before(ageMs),
});

const learningIssue = (number: number, state: 'open' | 'closed', ageMs: number): LearningIssue => ({
  number,
  state,
  created: before(ageMs),
});

const intro =
  'Foedrum opens this issue every 4 weeks. Once you give your go, the rack recipe cleans up the Brewery:';
const outro =
  "Nothing runs until you run `foedrum approve <n>` with this issue's number. To skip this cleanup, close the issue: the next one opens 4 weeks after this one was opened.";

// The Brewery's rack steps: each action the issue names, a gate and a brewer step it does not.
const rack = fakeRecipe({
  steps: ['archive', 'old', 'tmp', 'ask', 'clean'],
  actions: { archive: 'archive', old: 'deleteArchives', tmp: 'deleteTemporary', ask: 'gate' },
  olderThan: { old: 90 * DAY, tmp: 36 * hour },
});

/** The learning issue #5, opened 2 days ago, whose batch has asked its list. */
const asking = { learning: [learningIssue(5, 'open', 2 * DAY)], asked: [5] };

/** A schedule on a Brewery whose rack issues are `listed`, its oldest batch `oldest` old. */
const setup = (
  listed: readonly RackIssue[] | Error,
  options: {
    oldest?: number;
    rack?: RackScheduleOptions['rack'];
    openError?: Error;
    /** The read answers only once this settles. */
    hold?: Promise<void>;
    /** The Brewery's learning issues, or the error their read fails with. */
    learning?: readonly LearningIssue[] | Error;
    /** The learning issues whose batch has asked its list. */
    asked?: readonly number[];
  } = {},
) => {
  let now = t0;
  const controller = new AbortController();
  const lists: (AbortSignal | undefined)[] = [];
  const learningLists: (AbortSignal | undefined)[] = [];
  const askedAbout: number[] = [];
  const opens: {
    kind: 'rack' | 'learning';
    title: string;
    body: string;
    signal: AbortSignal | undefined;
  }[] = [];
  const opened: number[] = [];
  const openedLearning: number[] = [];
  const failed: unknown[] = [];
  const issues: RackIssues = {
    list: async (signal) => {
      lists.push(signal);
      await options.hold;
      if (listed instanceof Error) throw listed;
      return listed;
    },
    open: async (title, body, signal) => {
      opens.push({ kind: 'rack', title, body, signal });
      if (options.openError !== undefined) throw options.openError;
      return 43;
    },
  };
  const learning: LearningIssues = {
    list: async (signal) => {
      learningLists.push(signal);
      await options.hold;
      const issuesListed = options.learning ?? [];
      if (issuesListed instanceof Error) throw issuesListed;
      return issuesListed;
    },
    open: async (title, body, signal) => {
      opens.push({ kind: 'learning', title, body, signal });
      if (options.openError !== undefined) throw options.openError;
      return 42;
    },
  };
  const schedule = createRackSchedule({
    issues,
    learning,
    asked: (issue) => {
      askedAbout.push(issue);
      return options.asked?.includes(issue) ?? false;
    },
    oldest: () => (options.oldest === undefined ? undefined : before(options.oldest)),
    rack: options.rack ?? rack,
    clock: () => now,
    signal: controller.signal,
    opened: (issue) => opened.push(issue),
    openedLearning: (issue) => openedLearning.push(issue),
    failed: (error) => failed.push(error),
  });
  /** One poll, and the wait for its read. */
  const poll = async () => {
    schedule.poll();
    await schedule.settled();
  };
  return {
    schedule,
    poll,
    controller,
    lists,
    learningLists,
    askedAbout,
    opens,
    opened,
    openedLearning,
    failed,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
};

describe('createRackSchedule', () => {
  describe('when it opens a learning issue', () => {
    it('opens the first one when the oldest batch is 28 days old', async () => {
      const fixture = setup([], { oldest: 28 * DAY });
      await fixture.poll();
      assert.deepStrictEqual(
        fixture.opens.map(({ kind }) => kind),
        ['learning'],
      );
      assert.deepStrictEqual(fixture.openedLearning, [42]);
      assert.deepStrictEqual(fixture.opened, []);
      assert.deepStrictEqual(fixture.failed, []);
    });

    it('opens none for the first one before the oldest batch is 28 days old', async () => {
      const fixture = setup([], { oldest: 28 * DAY - 1 });
      await fixture.poll();
      assert.equal(fixture.lists.length, 1);
      assert.deepStrictEqual(fixture.opens, []);
    });

    it('opens none for the first one when the Brewery has no batch', async () => {
      const fixture = setup([]);
      await fixture.poll();
      assert.equal(fixture.lists.length, 1);
      assert.deepStrictEqual(fixture.opens, []);
      assert.deepStrictEqual(fixture.opened, []);
    });

    it('opens one when every rack issue is closed and the newest is 28 days old', async () => {
      const fixture = setup([rackIssue('closed', 60 * DAY), rackIssue('closed', 28 * DAY)]);
      await fixture.poll();
      assert.deepStrictEqual(
        fixture.opens.map(({ kind }) => kind),
        ['learning'],
      );
      assert.deepStrictEqual(fixture.openedLearning, [42]);
      assert.deepStrictEqual(fixture.opened, []);
    });

    it('opens none while the newest is younger than 28 days', async () => {
      const fixture = setup([rackIssue('closed', 60 * DAY), rackIssue('closed', 28 * DAY - 1)]);
      await fixture.poll();
      assert.deepStrictEqual(fixture.opens, []);
    });

    it('opens none while one is open, however old, and however old the oldest batch', async () => {
      const fixture = setup([rackIssue('open', 40 * DAY)], { oldest: 90 * DAY });
      await fixture.poll();
      assert.equal(fixture.lists.length, 1);
      assert.deepStrictEqual(fixture.opens, []);
    });

    it('stops its reads and its open with its signal', async () => {
      const fixture = setup([], { oldest: 30 * DAY });
      await fixture.poll();
      assert.deepStrictEqual(fixture.lists, [fixture.controller.signal]);
      assert.deepStrictEqual(fixture.learningLists, [fixture.controller.signal]);
      assert.deepStrictEqual(
        fixture.opens.map(({ signal }) => signal),
        [fixture.controller.signal],
      );
    });

    it('opens none beside an open rack issue, though the newest learning issue is closed and 28 days old', async () => {
      const fixture = setup([rackIssue('open', 40 * DAY)], {
        learning: [learningIssue(5, 'closed', 28 * DAY)],
      });
      await fixture.poll();
      assert.equal(fixture.learningLists.length, 1);
      assert.deepStrictEqual(fixture.opens, []);
    });
  });

  describe('when it opens the rack issue', () => {
    it('opens it once the newest learning issue’s batch has asked its list, with no answer', async () => {
      const fixture = setup([], asking);
      await fixture.poll();
      assert.deepStrictEqual(fixture.askedAbout, [5]);
      assert.deepStrictEqual(
        fixture.opens.map(({ kind }) => kind),
        ['rack'],
      );
      assert.deepStrictEqual(fixture.opened, [43]);
      assert.deepStrictEqual(fixture.openedLearning, []);
      assert.deepStrictEqual(fixture.failed, []);
    });

    it('opens it after a learning issue a person started when the last rack issue is older', async () => {
      const fixture = setup([rackIssue('closed', 10 * DAY)], {
        learning: [learningIssue(7, 'open', DAY)],
        asked: [7],
      });
      await fixture.poll();
      assert.deepStrictEqual(
        fixture.opens.map(({ kind }) => kind),
        ['rack'],
      );
    });

    it('opens none while the learning batch has not asked its list', async () => {
      const fixture = setup([], { oldest: 30 * DAY, learning: asking.learning });
      await fixture.poll();
      assert.deepStrictEqual(fixture.opens, []);
    });

    it('asks of the newest learning issue, not of an older one', async () => {
      const fixture = setup([rackIssue('closed', 70 * DAY)], {
        learning: [learningIssue(4, 'closed', 60 * DAY), learningIssue(5, 'open', 2 * DAY)],
        asked: [4],
      });
      await fixture.poll();
      assert.deepStrictEqual(fixture.opens, []);
    });

    it('opens it when the newest learning issue is closed and its batch never asked, however young', async () => {
      const fixture = setup([rackIssue('closed', 90 * DAY)], {
        learning: [learningIssue(5, 'closed', DAY)],
      });
      await fixture.poll();
      assert.deepStrictEqual(
        fixture.opens.map(({ kind }) => kind),
        ['rack'],
      );
      assert.deepStrictEqual(fixture.opened, [43]);
      assert.deepStrictEqual(fixture.openedLearning, []);
    });

    it('opens it when the newest learning issue is open, 28 days old, and its batch never asked', async () => {
      const fixture = setup([rackIssue('closed', 90 * DAY)], {
        learning: [learningIssue(5, 'open', 28 * DAY)],
      });
      await fixture.poll();
      assert.deepStrictEqual(
        fixture.opens.map(({ kind }) => kind),
        ['rack'],
      );
      assert.deepStrictEqual(fixture.opened, [43]);
    });

    it('opens it when the newest learning issue is open, older than 28 days, and its batch never asked', async () => {
      const fixture = setup([rackIssue('closed', 60 * DAY)], {
        oldest: 90 * DAY,
        learning: [learningIssue(5, 'open', 40 * DAY)],
      });
      await fixture.poll();
      assert.deepStrictEqual(
        fixture.opens.map(({ kind }) => kind),
        ['rack'],
      );
    });

    it('opens none when the newest learning issue is open, a day short of 28 days, and its batch never asked', async () => {
      const fixture = setup([rackIssue('closed', 90 * DAY)], {
        learning: [learningIssue(5, 'open', 28 * DAY - 1)],
      });
      await fixture.poll();
      assert.deepStrictEqual(fixture.askedAbout, [5]);
      assert.deepStrictEqual(fixture.opens, []);
    });

    it('opens none beside a rack issue opened after the learning issue, though it asked', async () => {
      const fixture = setup([rackIssue('closed', 2 * DAY)], {
        learning: [learningIssue(5, 'open', 40 * DAY)],
        asked: [5],
      });
      await fixture.poll();
      assert.deepStrictEqual(fixture.opens, []);
    });

    it('opens none beside an open rack issue older than the learning issue, though it asked', async () => {
      const fixture = setup([rackIssue('open', 10 * DAY)], {
        learning: [learningIssue(5, 'open', 2 * DAY)],
        asked: [5],
      });
      await fixture.poll();
      assert.equal(fixture.learningLists.length, 1);
      assert.deepStrictEqual(fixture.opens, []);
      assert.deepStrictEqual(fixture.opened, []);
    });
  });

  describe('the learning issue it opens', () => {
    it('is titled for the learning and tells a person to approve it', async () => {
      const fixture = setup([], { oldest: 30 * DAY });
      await fixture.poll();
      const [made] = fixture.opens;
      assert.equal(made?.kind, 'learning');
      assert.match(made?.title ?? '', /learn/i);
      assert.notEqual(made?.title, 'Rack: clean up the Brewery');
      assert.match(made?.body ?? '', /foedrum approve <n>/);
    });
  });

  describe('the rack issue it opens', () => {
    it("is titled and told from the rack recipe's own steps and ages", async () => {
      const fixture = setup([], asking);
      await fixture.poll();
      assert.equal(fixture.opens[0]?.title, 'Rack: clean up the Brewery');
      assert.equal(
        fixture.opens[0]?.body,
        [
          intro,
          '',
          '- it archives the finished batches whose newest attempt is 30 days old on the state branch,',
          '- it deletes archive folders older than 90 days,',
          '- it deletes temporary files in .foedrum/tmp/ older than 36 hours,',
          '',
          outro,
        ].join('\n'),
      );
    });

    it('says each age in the largest unit it is a whole number of', async () => {
      const ages: [number | undefined, string][] = [
        [undefined, ''],
        [DAY, ' older than 1 day'],
        [2 * DAY, ' older than 2 days'],
        [hour, ' older than 1 hour'],
        [90 * 60_000, ' older than 90 minutes'],
        [60_000, ' older than 1 minute'],
        [30_000, ' older than 30 seconds'],
        [1_000, ' older than 1 second'],
        [1_500, ' older than 1.5 seconds'],
      ];
      const steps = ages.map((_, index) => `delete${index}`);
      const deleting = fakeRecipe({
        steps,
        actions: Object.fromEntries(steps.map((step) => [step, 'deleteArchives'])),
        olderThan: Object.fromEntries(
          ages.flatMap(([ms], index) => (ms === undefined ? [] : [[`delete${index}`, ms]])),
        ),
      });
      const fixture = setup([], { ...asking, rack: deleting });
      await fixture.poll();
      assert.equal(
        fixture.opens[0]?.body,
        [
          intro,
          '',
          ...ages.map(([, words]) => `- it deletes archive folders${words},`),
          '',
          outro,
        ].join('\n'),
      );
    });

    it('names no step of a recipe that has no cleanup', async () => {
      const gated = fakeRecipe({
        steps: ['ask', 'work'],
        actions: { ask: 'gate', work: 'openPullRequest' },
      });
      const fixture = setup([], { ...asking, rack: gated });
      await fixture.poll();
      assert.equal(fixture.opens[0]?.body, [intro, '', '', outro].join('\n'));
    });
  });

  describe('when it reads', () => {
    it('reads at its first poll, and not twice while a read is underway', async () => {
      let release = (): void => {};
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      const fixture = setup([], { hold });
      fixture.schedule.poll();
      // Hours later by the clock, but the read has not come back.
      fixture.advance(5 * hour);
      fixture.schedule.poll();
      assert.equal(fixture.lists.length, 1);
      release();
      await fixture.schedule.settled();
      assert.equal(fixture.lists.length, 1);
    });

    it('reads again an hour after the last read began, not before', async () => {
      const fixture = setup([rackIssue('closed', DAY)]);
      await fixture.poll();
      assert.equal(fixture.lists.length, 1);
      fixture.advance(hour - 1);
      await fixture.poll();
      assert.equal(fixture.lists.length, 1);
      fixture.advance(1);
      await fixture.poll();
      assert.equal(fixture.lists.length, 2);
      // The hour counts from that read.
      fixture.advance(hour - 1);
      await fixture.poll();
      assert.equal(fixture.lists.length, 2);
    });

    it('reads the learning issues with each read of the rack issues', async () => {
      const fixture = setup([rackIssue('closed', DAY)]);
      await fixture.poll();
      assert.equal(fixture.learningLists.length, 1);
      fixture.advance(hour - 1);
      await fixture.poll();
      assert.equal(fixture.learningLists.length, 1);
      fixture.advance(1);
      await fixture.poll();
      assert.equal(fixture.learningLists.length, 2);
    });

    it('settles at once when no read is underway', async () => {
      const fixture = setup([]);
      await fixture.schedule.settled();
      assert.deepStrictEqual(fixture.lists, []);
    });
  });

  describe('when a read or an open fails', () => {
    it('says so, opens nothing, and reads again an hour on', async () => {
      const error = new Error('GitHub answered 500');
      const fixture = setup(error, { oldest: 30 * DAY });
      await fixture.poll();
      assert.deepStrictEqual(fixture.failed, [error]);
      assert.deepStrictEqual(fixture.opens, []);
      fixture.advance(hour);
      await fixture.poll();
      assert.equal(fixture.lists.length, 2);
      assert.deepStrictEqual(fixture.failed, [error, error]);
    });

    it('says so when the read of the learning issues fails, and opens nothing', async () => {
      const error = new Error('GitHub answered 502');
      const fixture = setup([], { oldest: 30 * DAY, learning: error });
      await fixture.poll();
      assert.deepStrictEqual(fixture.failed, [error]);
      assert.deepStrictEqual(fixture.opens, []);
    });

    it('says so when the open is refused, and opens no second one before the next read', async () => {
      const error = new Error('GitHub answered 403');
      const fixture = setup([], { oldest: 30 * DAY, openError: error });
      await fixture.poll();
      assert.deepStrictEqual(fixture.failed, [error]);
      assert.deepStrictEqual(fixture.opened, []);
      assert.deepStrictEqual(fixture.openedLearning, []);
      fixture.advance(hour - 1);
      await fixture.poll();
      assert.equal(fixture.opens.length, 1);
    });

    it('says nothing of a read the stop ended', async () => {
      const fixture = setup(new Error('aborted'), { oldest: 30 * DAY });
      fixture.controller.abort();
      await fixture.poll();
      assert.equal(fixture.lists.length, 1);
      assert.deepStrictEqual(fixture.failed, []);
      assert.deepStrictEqual(fixture.opened, []);
    });
  });
});
