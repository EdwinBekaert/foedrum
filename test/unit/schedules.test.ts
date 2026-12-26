// The schedules of foedrum.jsonc (#1893): when an entry is next due, the issue it opens, and the
// schedule that opens it, over a fake code host and a clock the test moves: no timer, no network.
// The wall-clock times (`at`, `on`) are read in a zone the test gives, so no outcome depends on the
// machine's own. 2026-12-14 is a Monday, and Brussels is UTC+1 in December and UTC+2 in summer.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createSchedules,
  nextTime,
  type Schedule,
  type ScheduleIssue,
  type ScheduleIssues,
  scheduleLine,
  scheduleLines,
  scheduleText,
} from '../../src/engine/schedules.ts';

const HOUR = 3_600_000;
const BRUSSELS = 'Europe/Brussels';
const stocktake: Schedule = { recipe: 'stocktake', every: '7d' };

describe('nextTime', () => {
  const due = (schedule: Schedule, last: string | undefined, now: string, zone = BRUSSELS) =>
    nextTime(
      schedule,
      last === undefined ? undefined : new Date(last),
      new Date(now),
      zone,
    ).toISOString();

  describe('with only `every`', () => {
    it('is the last issue plus the days, to the millisecond', () => {
      assert.equal(
        due(stocktake, '2026-12-01T12:00:00.123Z', '2026-12-02T00:00:00.000Z'),
        '2026-12-08T12:00:00.123Z',
      );
      assert.equal(
        due(
          { recipe: 'repitch', every: '28d' },
          '2026-12-01T12:00:00.000Z',
          '2026-12-02T00:00:00Z',
        ),
        '2026-12-29T12:00:00.000Z',
      );
    });

    it('is now when no issue was ever opened', () => {
      assert.equal(
        due(stocktake, undefined, '2026-12-15T10:00:00.000Z'),
        '2026-12-15T10:00:00.000Z',
      );
    });

    it('does not depend on now when an issue was opened', () => {
      assert.equal(
        due(stocktake, '2026-12-01T12:00:00.000Z', '2027-03-01T00:00:00.000Z'),
        '2026-12-08T12:00:00.000Z',
      );
    });
  });

  describe('with `at`', () => {
    const daily: Schedule = { recipe: 'stocktake', every: '1d', at: '09:00' };
    const weekly: Schedule = { recipe: 'stocktake', every: '7d', at: '09:00' };

    it('is that time of day on the day the days after the last issue come to, in the zone', () => {
      // 09:05 in Brussels, opened late by the hourly read: the next one is the same time a week on.
      assert.equal(
        due(weekly, '2026-12-01T08:05:00.000Z', '2026-12-02T00:00:00.000Z'),
        '2026-12-08T08:00:00.000Z',
      );
      // 08:30 local: a day on is the next day at 09:00 local.
      assert.equal(
        due(daily, '2026-12-01T07:30:00.000Z', '2026-12-01T08:00:00.000Z'),
        '2026-12-02T08:00:00.000Z',
      );
    });

    it('reads both digits of the minutes of `at`', () => {
      const halfPast: Schedule = { recipe: 'stocktake', every: '7d', at: '09:30' };
      assert.equal(
        due(halfPast, '2026-12-01T08:05:00.000Z', '2026-12-02T00:00:00.000Z'),
        '2026-12-08T08:30:00.000Z',
      );
      const quarterTo: Schedule = { recipe: 'stocktake', every: '7d', at: '17:45' };
      assert.equal(
        due(quarterTo, '2026-12-01T08:05:00.000Z', '2026-12-02T00:00:00.000Z'),
        '2026-12-08T16:45:00.000Z',
      );
    });

    it('counts the days in the zone, not in UTC', () => {
      // 2026-12-02 00:30 in Brussels is still 2026-12-01 in UTC.
      assert.equal(
        due(daily, '2026-12-01T23:30:00.000Z', '2026-12-02T00:00:00.000Z'),
        '2026-12-03T08:00:00.000Z',
      );
    });

    it('reads the time in the zone it is given', () => {
      const last = '2026-12-01T08:05:00.000Z';
      assert.equal(due(weekly, last, last, 'UTC'), '2026-12-08T09:00:00.000Z');
      assert.equal(due(weekly, last, last, BRUSSELS), '2026-12-08T08:00:00.000Z');
    });

    it('follows the zone through summer time', () => {
      // Brussels is UTC+2 in June: 09:00 local is 07:00 UTC.
      assert.equal(
        due(weekly, '2026-06-01T07:05:00.000Z', '2026-06-02T00:00:00.000Z'),
        '2026-06-08T07:00:00.000Z',
      );
      // The clocks went forward on 2026-03-29: 09:00 on the 30th is 07:00 UTC, not 08:00.
      assert.equal(
        due(weekly, '2026-03-23T08:05:00.000Z', '2026-03-24T00:00:00.000Z'),
        '2026-03-30T07:00:00.000Z',
      );
    });

    it('is now when no issue was ever opened: the time of day delays no first issue', () => {
      assert.equal(due(daily, undefined, '2026-12-15T06:00:00.000Z'), '2026-12-15T06:00:00.000Z');
      assert.equal(due(daily, undefined, '2026-12-15T08:00:01.000Z'), '2026-12-15T08:00:01.000Z');
    });
  });

  describe('with `on`', () => {
    const mondays: Schedule = { recipe: 'stocktake', every: '7d', on: 'mon', at: '09:00' };

    it('is the first such weekday on or after the day the days come to', () => {
      // 2026-12-08 is a Tuesday: the Monday after is the 14th.
      assert.equal(
        due(mondays, '2026-12-01T12:00:00.000Z', '2026-12-02T00:00:00.000Z'),
        '2026-12-14T08:00:00.000Z',
      );
    });

    it('is that very day when the days come to that weekday', () => {
      assert.equal(
        due(mondays, '2026-12-07T08:10:00.000Z', '2026-12-08T00:00:00.000Z'),
        '2026-12-14T08:00:00.000Z',
      );
    });

    it('is midnight of that day, in the zone, without `at`', () => {
      assert.equal(
        due(
          { recipe: 'stocktake', every: '7d', on: 'mon' },
          '2026-12-01T12:00:00.000Z',
          '2026-12-02T00:00:00Z',
        ),
        '2026-12-13T23:00:00.000Z',
      );
    });

    it('names each weekday', () => {
      const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
      // Every one, from the Tuesday 2026-12-01 a day on: 2026-12-02 is a Wednesday.
      const found = days.map((on) =>
        due(
          { recipe: 'stocktake', every: '1d', on, at: '09:00' },
          '2026-12-01T12:00:00.000Z',
          '2026-12-01T12:00:00Z',
        ),
      );
      assert.deepEqual(found, [
        '2026-12-07T08:00:00.000Z',
        '2026-12-08T08:00:00.000Z',
        '2026-12-02T08:00:00.000Z',
        '2026-12-03T08:00:00.000Z',
        '2026-12-04T08:00:00.000Z',
        '2026-12-05T08:00:00.000Z',
        '2026-12-06T08:00:00.000Z',
      ]);
    });

    it('is now when no issue was ever opened: the weekday delays no first issue', () => {
      // A Tuesday, though the entry is for Mondays.
      assert.equal(due(mondays, undefined, '2026-12-15T10:00:00.000Z'), '2026-12-15T10:00:00.000Z');
    });
  });
});

describe('scheduleText', () => {
  it('titles the issue for the recipe', () => {
    assert.match(scheduleText(stocktake).title, /stocktake/);
    assert.notEqual(
      scheduleText(stocktake).title,
      scheduleText({ recipe: 'repitch', every: '28d' }).title,
    );
  });

  it('titles the issues of one recipe for each repository, so each entry has its own', () => {
    const web = scheduleText({ ...stocktake, repository: 'acme/web' }).title;
    const api = scheduleText({ ...stocktake, repository: 'acme/api' }).title;
    assert.match(web, /stocktake/);
    assert.match(web, /acme\/web/);
    assert.match(api, /acme\/api/);
    assert.notEqual(web, api);
    assert.notEqual(web, scheduleText(stocktake).title);
  });

  it('gives the repository on the first line and the body after it', () => {
    const { body } = scheduleText({
      ...stocktake,
      repository: 'acme/web',
      body: 'lenses: design-conformance',
    });
    const [first, ...rest] = body.split('\n');
    assert.equal(first, 'acme/web');
    assert.equal(rest.join('\n').trim(), 'lenses: design-conformance');
  });

  it('gives the repository alone when there is no body', () => {
    assert.equal(scheduleText({ ...stocktake, repository: 'acme/web' }).body.trim(), 'acme/web');
  });

  it('gives the body as it is when there is no repository, the text of a multi-line body whole', () => {
    const text = 'lenses: design-conformance\n\nand a second paragraph';
    assert.equal(scheduleText({ ...stocktake, body: text }).body, text);
  });

  it('gives an empty body for an entry with neither', () => {
    assert.equal(scheduleText(stocktake).body, '');
  });
});

describe('scheduleLine', () => {
  const next = new Date('2026-12-29T12:00:00.000Z');

  it('says the recipe, the days and the next time to the minute in UTC', () => {
    assert.equal(
      scheduleLine({ recipe: 'repitch', every: '28d' }, next),
      'schedule repitch every 28d: next 2026-12-29 12:00 UTC',
    );
  });

  it('says the repository, the weekday and the time of day an entry has', () => {
    assert.equal(
      scheduleLine(
        { recipe: 'stocktake', every: '7d', on: 'mon', at: '09:00', repository: 'acme/web' },
        new Date('2026-12-14T08:00:59.000Z'),
      ),
      'schedule stocktake in acme/web every 7d on mon at 09:00: next 2026-12-14 08:00 UTC',
    );
  });
});

describe('scheduleLines', () => {
  const now = new Date('2026-12-15T10:00:00.000Z');
  /** The code host's issues of each label; the labels read are recorded. */
  const host = (issues: readonly (ScheduleIssue & { label: string })[], error?: Error) => {
    const read: { label: string; signal: AbortSignal | undefined }[] = [];
    return {
      read,
      issues: {
        list: async (label: string, signal?: AbortSignal) => {
          read.push({ label, signal });
          if (error !== undefined) throw error;
          return issues.filter((issue) => issue.label === label);
        },
      },
    };
  };
  const issueOf = (schedule: Schedule, number: number, created: string) => ({
    label: `recipe:${schedule.recipe}`,
    number,
    title: scheduleText(schedule).title,
    state: 'closed' as const,
    created,
  });

  it('gives one line for each entry, its next time counted from its last issue', async () => {
    const repitch: Schedule = { recipe: 'repitch', every: '28d' };
    const { issues } = host([issueOf(repitch, 4, '2026-12-01T12:00:00.000Z')]);
    assert.deepEqual(await scheduleLines([repitch], issues, now, BRUSSELS), [
      'schedule repitch every 28d: next 2026-12-29 12:00 UTC',
    ]);
  });

  it('gives now as the next time of an entry that was never opened', async () => {
    const { issues } = host([]);
    assert.deepEqual(await scheduleLines([stocktake], issues, now, BRUSSELS), [
      'schedule stocktake every 7d: next 2026-12-15 10:00 UTC',
    ]);
  });

  it('reads `at` and `on` in the zone it is given, and shows the time in UTC', async () => {
    const mondays: Schedule = {
      recipe: 'stocktake',
      every: '7d',
      on: 'mon',
      at: '09:00',
      repository: 'acme/web',
    };
    const { issues } = host([issueOf(mondays, 4, '2026-12-01T12:00:00.000Z')]);
    assert.deepEqual(await scheduleLines([mondays], issues, now, BRUSSELS), [
      'schedule stocktake in acme/web every 7d on mon at 09:00: next 2026-12-14 08:00 UTC',
    ]);
  });

  it('keeps the order of the entries, and tells the entries of one recipe apart by their issues', async () => {
    const web: Schedule = { ...stocktake, repository: 'acme/web' };
    const api: Schedule = { ...stocktake, repository: 'acme/api' };
    const { issues, read } = host([issueOf(web, 4, '2026-12-01T12:00:00.000Z')]);
    assert.deepEqual(await scheduleLines([api, web], issues, now, BRUSSELS), [
      'schedule stocktake in acme/api every 7d: next 2026-12-15 10:00 UTC',
      'schedule stocktake in acme/web every 7d: next 2026-12-08 12:00 UTC',
    ]);
    // One read of the label, not one for each entry.
    assert.deepEqual(
      read.map(({ label }) => label),
      ['recipe:stocktake'],
    );
  });

  it('reads with the signal it is given', async () => {
    const { issues, read } = host([]);
    const signal = new AbortController().signal;
    await scheduleLines([stocktake], issues, now, BRUSSELS, signal);
    assert.deepEqual(read, [{ label: 'recipe:stocktake', signal }]);
  });

  it('gives no line and reads nothing for no entry', async () => {
    const { issues, read } = host([]);
    assert.deepEqual(await scheduleLines([], issues, now, BRUSSELS), []);
    assert.deepEqual(read, []);
  });

  it('fails with the error of a read that failed', async () => {
    const error = new Error('GitHub answered 502');
    const { issues } = host([], error);
    await assert.rejects(scheduleLines([stocktake], issues, now, BRUSSELS), error);
  });

  const repitch: Schedule = { recipe: 'repitch', every: '28d' };
  const rack: Schedule = { recipe: 'rack', every: '28d', after: 'repitch' };

  it('says which issue an entry that runs after another waits for, until its batch asked', async () => {
    const { issues } = host([
      // 40 days before now.
      issueOf(rack, 4, '2026-11-05T10:00:00.000Z'),
      { ...issueOf(repitch, 5, '2026-12-13T10:00:00.000Z'), state: 'open' },
    ]);
    const lines = (asked: boolean) =>
      scheduleLines([repitch, rack], issues, now, 'UTC', undefined, () => asked);
    const [learning, waiting = ''] = await lines(false);
    assert.equal(learning, 'schedule repitch every 28d: waits for #5 to close');
    assert.match(waiting, /^schedule rack every 28d.*\bwaits\b.*#5\b/);
    assert.doesNotMatch(waiting, /next \d/);
    const [, released = ''] = await lines(true);
    assert.match(released, /^schedule rack every 28d.*: next 2026-12-03 10:00 UTC$/);
  });

  it('says that an entry waits for the next issue of the one it runs after when none is newer', async () => {
    for (const listed of [
      [],
      [
        issueOf(rack, 4, '2026-11-05T10:00:00.000Z'),
        issueOf(repitch, 3, '2026-10-26T10:00:00.000Z'),
      ],
    ]) {
      const { issues } = host(listed);
      const [, waiting = ''] = await scheduleLines(
        [repitch, rack],
        issues,
        now,
        'UTC',
        undefined,
        () => true,
      );
      assert.match(waiting, /^schedule rack every 28d.*\bwaits\b.*\brepitch\b/);
      assert.doesNotMatch(waiting, /next \d/);
    }
  });
});

describe('createSchedules', () => {
  type Stored = ScheduleIssue & { label: string; body: string };

  /** A schedule over a code host that keeps the issues it is given and the ones it opens. */
  const setup = (
    schedules: readonly Schedule[],
    options: {
      listError?: Error;
      openError?: Error;
      /** The read answers only once this settles. */
      hold?: Promise<void>;
      /** The issues are listed newest first. */
      newestFirst?: boolean;
      zone?: string;
      /** The issues whose batch has asked its list. */
      asked?: ReadonlySet<number>;
    } = {},
  ) => {
    let now = new Date('2026-12-15T10:00:00.000Z');
    const controller = new AbortController();
    const store: Stored[] = [];
    const lists: { label: string; signal: AbortSignal | undefined }[] = [];
    const askedAbout: [number, string][] = [];
    const opens: { label: string; title: string; body: string; signal: AbortSignal | undefined }[] =
      [];
    const opened: { schedule: Schedule; issue: number }[] = [];
    const failed: unknown[] = [];
    const issues: ScheduleIssues = {
      list: async (label, signal) => {
        lists.push({ label, signal });
        await options.hold;
        if (options.listError !== undefined) throw options.listError;
        const listed = store.filter((issue) => issue.label === label);
        return (options.newestFirst === true ? listed.reverse() : listed).map(
          ({ label: _label, body: _body, ...issue }) => issue,
        );
      },
      open: async (label, title, body, signal) => {
        opens.push({ label, title, body, signal });
        if (options.openError !== undefined) throw options.openError;
        const number = 11 + store.length;
        store.push({ label, title, body, number, state: 'open', created: now.toISOString() });
        return number;
      },
    };
    const schedule = createSchedules({
      schedules,
      issues,
      clock: () => now,
      zone: options.zone ?? BRUSSELS,
      signal: controller.signal,
      asked: (issue, recipe) => {
        askedAbout.push([issue, recipe]);
        return options.asked?.has(issue) ?? false;
      },
      opened: (each, issue) => opened.push({ schedule: each, issue }),
      failed: (error) => failed.push(error),
    });
    return {
      schedule,
      controller,
      store,
      lists,
      opens,
      opened,
      failed,
      askedAbout,
      /** An issue the host holds, of the entry unless `title` says otherwise, opened `days` ago. */
      seed: (
        entry: Schedule,
        number: number,
        days: number,
        state: 'open' | 'closed',
        title = scheduleText(entry).title,
      ) => {
        const created = new Date(now.getTime() - days * 24 * HOUR).toISOString();
        store.push({ label: `recipe:${entry.recipe}`, number, title, body: '', state, created });
      },
      /** Moves the clock to `iso`. */
      at: (iso: string) => {
        now = new Date(iso);
      },
      advance: (ms: number) => {
        now = new Date(now.getTime() + ms);
      },
      /** One poll at `iso`, and the wait for its read. */
      pollAt: async (iso: string) => {
        now = new Date(iso);
        schedule.poll();
        await schedule.settled();
      },
      poll: async () => {
        schedule.poll();
        await schedule.settled();
      },
      /** Closes the issue `number`. */
      close: (number: number) => {
        const found = store.find((issue) => issue.number === number);
        assert.ok(found !== undefined, `no issue ${number}`);
        found.state = 'closed';
      },
    };
  };

  describe('when an entry is due', () => {
    it('opens the issue of an entry never opened, labelled for its recipe, at the first poll', async () => {
      const fixture = setup([stocktake]);
      await fixture.poll();
      assert.deepEqual(fixture.opens, [
        {
          label: 'recipe:stocktake',
          ...scheduleText(stocktake),
          signal: fixture.controller.signal,
        },
      ]);
      assert.deepEqual(fixture.opened, [{ schedule: stocktake, issue: 11 }]);
      assert.deepEqual(fixture.failed, []);
    });

    it('opens it with the repository on its first line and the body after it', async () => {
      const entry: Schedule = {
        ...stocktake,
        repository: 'acme/web',
        body: 'lenses: design-conformance',
      };
      const fixture = setup([entry]);
      await fixture.poll();
      const [first, ...rest] = (fixture.store[0]?.body ?? '').split('\n');
      assert.equal(first, 'acme/web');
      assert.equal(rest.join('\n').trim(), 'lenses: design-conformance');
    });

    it('opens none before the days after its last issue have passed, and one once they have', async () => {
      const fixture = setup([stocktake]);
      await fixture.pollAt('2026-12-01T12:00:00.000Z');
      assert.equal(fixture.opens.length, 1);
      fixture.close(11);
      // A second short of the 7 days: it reads, and opens none.
      await fixture.pollAt('2026-12-08T11:59:59.000Z');
      assert.equal(fixture.lists.length, 2);
      assert.equal(fixture.opens.length, 1);
      // An hour on, its read finds the time past.
      await fixture.pollAt('2026-12-08T12:59:59.000Z');
      assert.equal(fixture.opens.length, 2);
      assert.deepEqual(fixture.opened.at(-1), { schedule: stocktake, issue: 12 });
    });

    it('opens it at the very time it is due', async () => {
      const fixture = setup([stocktake]);
      await fixture.pollAt('2026-12-01T12:00:00.000Z');
      fixture.close(11);
      await fixture.pollAt('2026-12-08T12:00:00.000Z');
      assert.equal(fixture.opens.length, 2);
    });

    it('opens none while its last issue is open, however old', async () => {
      const fixture = setup([stocktake]);
      await fixture.pollAt('2026-12-01T12:00:00.000Z');
      await fixture.pollAt('2027-02-01T12:00:00.000Z');
      assert.equal(fixture.lists.length, 2);
      assert.equal(fixture.opens.length, 1);
    });

    it('counts from the day its last issue was opened, not the day it was closed', async () => {
      const fixture = setup([stocktake]);
      await fixture.pollAt('2026-12-01T12:00:00.000Z');
      await fixture.pollAt('2026-12-05T12:00:00.000Z');
      fixture.close(11);
      // Closed on the 5th, due on the 8th: nothing on the 7th.
      await fixture.pollAt('2026-12-07T12:00:00.000Z');
      assert.equal(fixture.opens.length, 1);
      await fixture.pollAt('2026-12-08T13:00:00.000Z');
      assert.equal(fixture.opens.length, 2);
    });

    it('counts from its newest issue, wherever the code host lists it', async () => {
      for (const newestFirst of [false, true]) {
        const fixture = setup([stocktake], { newestFirst });
        await fixture.pollAt('2026-11-01T12:00:00.000Z');
        fixture.close(11);
        await fixture.pollAt('2026-12-01T12:00:00.000Z');
        fixture.close(12);
        assert.equal(fixture.opens.length, 2, `newest first: ${newestFirst}`);
        // 2026-11-01 plus 7 days is long past; 2026-12-01 plus 7 days is not.
        await fixture.pollAt('2026-12-05T12:00:00.000Z');
        assert.equal(fixture.opens.length, 2, `newest first: ${newestFirst}`);
      }
    });

    it('opens one issue, not one for each time missed, when serve was stopped for weeks', async () => {
      const daily: Schedule = { recipe: 'stocktake', every: '1d' };
      const fixture = setup([daily]);
      await fixture.pollAt('2026-11-15T12:00:00.000Z');
      fixture.close(11);
      // A month later, thirty times passed: one issue at the start, and none at the reads after it.
      await fixture.pollAt('2026-12-15T12:00:00.000Z');
      for (let hour = 1; hour <= 3; hour += 1) {
        fixture.advance(HOUR);
        await fixture.poll();
      }
      assert.equal(fixture.opens.length, 2);
      assert.equal(fixture.lists.length, 5);
    });

    it('opens none for a time missed while its last issue is still open', async () => {
      const fixture = setup([stocktake]);
      await fixture.pollAt('2026-10-01T12:00:00.000Z');
      await fixture.pollAt('2026-12-15T12:00:00.000Z');
      assert.equal(fixture.opens.length, 1);
    });

    it('finds the issue it opened by the next read, so a restart opens no second', async () => {
      const fixture = setup([stocktake]);
      await fixture.poll();
      // A new serve over the same issues: a new schedule, nothing kept from the first.
      const store = fixture.store;
      const second = createSchedules({
        schedules: [stocktake],
        issues: {
          list: async (label) =>
            store
              .filter((issue) => issue.label === label)
              .map(({ label: _label, body: _body, ...issue }) => issue),
          open: async () => assert.fail('a second issue was opened'),
        },
        clock: () => new Date('2026-12-15T10:00:00.000Z'),
        zone: BRUSSELS,
        signal: new AbortController().signal,
        opened: () => assert.fail('a second issue was opened'),
        failed: (error) => assert.fail(String(error)),
      });
      second.poll();
      await second.settled();
      assert.equal(store.length, 1);
    });

    it('opens an entry whose recipe is another beside it, each with its own label', async () => {
      const repitch: Schedule = { recipe: 'repitch', every: '7d' };
      const fixture = setup([stocktake, repitch]);
      await fixture.poll();
      assert.deepEqual(
        fixture.opens.map(({ label }) => label),
        ['recipe:stocktake', 'recipe:repitch'],
      );
      assert.deepEqual(
        fixture.opened.map(({ schedule }) => schedule),
        [stocktake, repitch],
      );
      // The open issue of one holds back the other no more than its own.
      fixture.close(12);
      await fixture.pollAt('2026-12-30T10:00:00.000Z');
      assert.deepEqual(
        fixture.opens.map(({ label }) => label),
        ['recipe:stocktake', 'recipe:repitch', 'recipe:repitch'],
      );
    });

    it('keeps the entries of one recipe on different repositories apart', async () => {
      const web: Schedule = { ...stocktake, repository: 'acme/web' };
      const api: Schedule = { ...stocktake, repository: 'acme/api' };
      const fixture = setup([web, api]);
      await fixture.pollAt('2026-12-01T12:00:00.000Z');
      assert.equal(fixture.opens.length, 2);
      const apiIssue = fixture.store.find(({ body }) => body.startsWith('acme/api'));
      assert.ok(apiIssue !== undefined);
      // Only api's issue is closed: web's stays open and holds web off, not api.
      fixture.close(apiIssue.number);
      await fixture.pollAt('2026-12-09T12:00:00.000Z');
      assert.equal(fixture.opens.length, 3);
      assert.ok(fixture.opens[2]?.body.startsWith('acme/api'), fixture.opens[2]?.body);
    });

    it('leaves the issues of its recipe that no entry opened out of the count: it reads its own title', async () => {
      const web: Schedule = { ...stocktake, repository: 'acme/web' };
      const fixture = setup([web]);
      // Someone else's issue under the same label, opened a day ago and still open.
      fixture.store.push({
        label: 'recipe:stocktake',
        number: 3,
        title: 'A stocktake someone asked for',
        body: '',
        state: 'open',
        created: '2026-12-14T10:00:00.000Z',
      });
      await fixture.poll();
      assert.equal(fixture.opens.length, 1);
    });
  });

  describe('with `on` and `at`', () => {
    const mondays: Schedule = { recipe: 'stocktake', every: '7d', on: 'mon', at: '09:00' };

    it('opens the first issue at once, on a Tuesday too, and the next at the next matching time', async () => {
      const fixture = setup([mondays]);
      await fixture.pollAt('2026-12-15T10:00:00.000Z');
      assert.equal(fixture.opens.length, 1);
      fixture.close(11);
      // 7 days on is Tuesday the 22nd: the Monday after is the 28th, 09:00 in Brussels, 08:00 UTC.
      await fixture.pollAt('2026-12-28T07:30:00.000Z');
      assert.equal(fixture.opens.length, 1);
      await fixture.pollAt('2026-12-28T08:30:00.000Z');
      assert.equal(fixture.opens.length, 2);
    });

    it('opens the next one the Monday a week on, whatever the hour its read opened this one', async () => {
      const fixture = setup([mondays]);
      await fixture.pollAt('2026-12-07T08:30:00.000Z');
      assert.equal(fixture.opens.length, 1);
      fixture.close(11);
      await fixture.pollAt('2026-12-14T07:30:00.000Z');
      assert.equal(fixture.opens.length, 1);
      await fixture.pollAt('2026-12-14T08:30:00.000Z');
      assert.equal(fixture.opens.length, 2);
    });

    it('reads the time in the zone it is given', async () => {
      const fixture = setup([mondays], { zone: 'UTC' });
      await fixture.pollAt('2026-12-07T08:30:00.000Z');
      fixture.close(11);
      // 08:30 UTC on the next Monday is before 09:00 there, though past 09:00 in Brussels.
      await fixture.pollAt('2026-12-14T08:30:00.000Z');
      assert.equal(fixture.opens.length, 1);
      await fixture.pollAt('2026-12-14T09:30:00.000Z');
      assert.equal(fixture.opens.length, 2);
    });
  });

  describe('an entry that runs after another', () => {
    const repitch: Schedule = { recipe: 'repitch', every: '28d' };
    const rack: Schedule = { recipe: 'rack', every: '28d', after: 'repitch' };
    type Fixture = ReturnType<typeof setup>;
    const opensOf = (fixture: Fixture, recipe = 'rack') =>
      fixture.opens.filter(({ label }) => label === `recipe:${recipe}`);

    it('the rack entry opens nothing until the learning batch asked its list', async () => {
      const asked = new Set<number>();
      const fixture = setup([repitch, rack], { asked });
      fixture.seed(repitch, 5, 2, 'open');
      await fixture.poll();
      assert.deepEqual(fixture.opens, []);
      assert.deepEqual(fixture.askedAbout, [[5, 'repitch']]);
      asked.add(5);
      fixture.advance(HOUR);
      await fixture.poll();
      assert.deepEqual(fixture.opens, [
        {
          label: 'recipe:rack',
          title: 'Scheduled rack',
          body: '',
          signal: fixture.controller.signal,
        },
      ]);
      assert.deepEqual(fixture.opened, [{ schedule: rack, issue: 12 }]);
    });

    it('the rack entry opens once the learning issue is closed or 28 days old', async () => {
      const cases: [string, number, 'open' | 'closed', number][] = [
        ['closed a day after it was opened', 1, 'closed', 1],
        ['open and 28 days old', 28, 'open', 1],
        ['open and a millisecond short of 28 days', 28 - 1 / 86_400_000, 'open', 0],
      ];
      for (const [name, days, state, opens] of cases) {
        const fixture = setup([repitch, rack]);
        fixture.seed(repitch, 5, days, state);
        await fixture.poll();
        assert.equal(opensOf(fixture).length, opens, name);
      }
    });

    it('the rack entry opens nothing while its learning entry has no issue yet', async () => {
      const fixture = setup([repitch, rack]);
      await fixture.poll();
      assert.deepEqual(
        fixture.opens.map(({ label }) => label),
        ['recipe:repitch'],
      );
    });

    it('the rack entry waits for a learning issue newer than its own last one', async () => {
      // Days since each learning issue was opened, beside a rack issue 40 days old. The learning entry
      // is due in none of them: a read that opened a newer learning issue would hold the cleanup by it.
      const seldom: Schedule = { ...repitch, every: '56d' };
      const cases: [number, number][] = [
        [50, 0],
        [40, 0],
        [40 - 1 / 86_400, 1],
      ];
      for (const [days, opens] of cases) {
        const fixture = setup([seldom, rack], { asked: new Set([5]) });
        fixture.seed(rack, 4, 40, 'closed');
        fixture.seed(repitch, 5, days, 'closed');
        await fixture.poll();
        assert.equal(opensOf(fixture).length, opens, `learning issue ${days} days old`);
      }
    });

    it('a learning issue its entry did not open releases nothing', async () => {
      const fixture = setup([repitch, rack], { asked: new Set([5, 6]) });
      fixture.seed(rack, 4, 40, 'closed');
      fixture.seed(repitch, 5, 50, 'closed');
      fixture.seed(repitch, 6, 1, 'closed', 'Learn from last week');
      await fixture.poll();
      assert.deepEqual(
        fixture.opens.map(({ label }) => label),
        ['recipe:repitch'],
      );
    });

    it('waits on the newest issue of the entry it runs after, wherever it is listed', async () => {
      for (const newestFirst of [true, false]) {
        const fixture = setup([repitch, rack], { asked: new Set([4]), newestFirst });
        fixture.seed(repitch, 4, 20, 'open');
        fixture.seed(repitch, 5, 2, 'open');
        await fixture.poll();
        assert.deepEqual(opensOf(fixture), [], `newest first: ${newestFirst}`);
        assert.deepEqual(fixture.askedAbout, [[5, 'repitch']]);
      }
    });

    it("waits for the other entry's issue of its own repository, whatever the recipes are named", async () => {
      const learn = (repository: string): Schedule => ({
        recipe: 'learn',
        every: '28d',
        repository,
      });
      const sweep = (repository: string): Schedule => ({
        recipe: 'sweep',
        every: '28d',
        repository,
        after: 'learn',
      });
      const fixture = setup([
        learn('acme/api'),
        learn('acme/web'),
        sweep('acme/api'),
        sweep('acme/web'),
      ]);
      fixture.seed(learn('acme/api'), 6, 2, 'open');
      fixture.seed(learn('acme/web'), 5, 2, 'closed');
      await fixture.poll();
      assert.deepEqual(
        opensOf(fixture, 'sweep').map(({ title }) => title),
        ['Scheduled sweep in acme/web'],
      );
      assert.deepEqual(
        fixture.askedAbout.find(([issue]) => issue === 6),
        [6, 'learn'],
      );
    });

    it('still waits for its own days and its open issue: regression test', async () => {
      for (const [days, state] of [
        [10, 'closed'],
        [40, 'open'],
      ] as const) {
        const fixture = setup([repitch, rack], { asked: new Set([5]) });
        fixture.seed(rack, 4, days, state);
        fixture.seed(repitch, 5, 1, 'closed');
        await fixture.poll();
        assert.equal(fixture.lists.length, 2);
        assert.deepEqual(fixture.opens, [], `rack issue ${state}, ${days} days old`);
      }
    });
  });

  describe('when it reads', () => {
    it('reads the label of an entry at its first poll, and not twice while a read is underway', async () => {
      let release = (): void => {};
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      const fixture = setup([stocktake], { hold });
      fixture.schedule.poll();
      fixture.advance(5 * HOUR);
      fixture.schedule.poll();
      assert.equal(fixture.lists.length, 1);
      release();
      await fixture.schedule.settled();
      assert.equal(fixture.lists.length, 1);
    });

    it('reads again an hour after the last read began, not before', async () => {
      const fixture = setup([stocktake]);
      await fixture.poll();
      assert.equal(fixture.lists.length, 1);
      fixture.advance(HOUR - 1);
      await fixture.poll();
      assert.equal(fixture.lists.length, 1);
      fixture.advance(1);
      await fixture.poll();
      assert.equal(fixture.lists.length, 2);
      // The hour counts from that read.
      fixture.advance(HOUR - 1);
      await fixture.poll();
      assert.equal(fixture.lists.length, 2);
    });

    it('reads nothing for no entry, and settles at once when no read is underway', async () => {
      const fixture = setup([]);
      await fixture.poll();
      await fixture.schedule.settled();
      assert.deepEqual(fixture.lists, []);
      assert.deepEqual(fixture.opens, []);
    });

    it('stops its reads and its opens with its signal', async () => {
      const fixture = setup([stocktake]);
      await fixture.poll();
      assert.deepEqual(
        fixture.lists.map(({ signal }) => signal),
        [fixture.controller.signal],
      );
      assert.deepEqual(
        fixture.opens.map(({ signal }) => signal),
        [fixture.controller.signal],
      );
    });
  });

  describe('when a read or an open fails', () => {
    it('says so, opens nothing, and reads again an hour on', async () => {
      const error = new Error('GitHub answered 500');
      const fixture = setup([stocktake], { listError: error });
      await fixture.poll();
      assert.deepEqual(fixture.failed, [error]);
      assert.deepEqual(fixture.opens, []);
      fixture.advance(HOUR);
      await fixture.poll();
      assert.equal(fixture.lists.length, 2);
      assert.deepEqual(fixture.failed, [error, error]);
    });

    it('says so when the open is refused, and opens no second one before the next read', async () => {
      const error = new Error('GitHub answered 403');
      const fixture = setup([stocktake], { openError: error });
      await fixture.poll();
      assert.deepEqual(fixture.failed, [error]);
      assert.deepEqual(fixture.opened, []);
      fixture.advance(HOUR - 1);
      await fixture.poll();
      assert.equal(fixture.opens.length, 1);
      fixture.advance(1);
      await fixture.poll();
      assert.equal(fixture.opens.length, 2);
    });

    it('says nothing of a read the stop ended', async () => {
      const fixture = setup([stocktake], { listError: new Error('aborted') });
      fixture.controller.abort();
      await fixture.poll();
      assert.equal(fixture.lists.length, 1);
      assert.deepEqual(fixture.failed, []);
      assert.deepEqual(fixture.opened, []);
    });
  });
});
