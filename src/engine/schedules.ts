// The schedules of foedrum.jsonc: each entry opens a Brewery issue labelled
// recipe:<recipe> when it is due. Serve keeps no date: the issues it opened are its own record, found
// by the next read, so a crash after an open opens no second, and a time missed while serve was
// stopped opens one issue, since the next time counts from the last issue's opening.

import type { Schedule } from '../schemas/brewery-config.ts';
import { newestOf } from './rack-schedule.ts';
import { fromWallClock, utcMinute, wallClock } from './wall-clock.ts';

export type { Schedule } from '../schemas/brewery-config.ts';

/** A Brewery issue labelled recipe:<recipe>, as the code host lists it. */
export interface ScheduleIssue {
  number: number;
  title: string;
  state: 'open' | 'closed';
  /** When it was opened, ISO 8601. */
  created: string;
}

/** The Brewery's issues on the code host, by label. Every call stops when `signal` aborts. */
export interface ScheduleIssues {
  /** Every issue labelled `label`, open or closed, without pull requests. */
  list(label: string, signal?: AbortSignal): Promise<readonly ScheduleIssue[]>;
  /** Opens an issue labelled `label`; its number. */
  open(label: string, title: string, body: string, signal?: AbortSignal): Promise<number>;
}

/** How long between serve's reads of the issues. */
const READ_EVERY_MS = 3_600_000;

const DAY_MS = 86_400_000;

/** `Date.getUTCDay`'s order. */
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const labelOf = (schedule: Schedule): string => `recipe:${schedule.recipe}`;

/**
 * The title and the text of the issue an entry opens. The title names the recipe and the repository,
 * so the issues of one entry are found among those of its label; the text carries the repository on
 * its first line and the entry's body after it.
 */
export const scheduleText = (schedule: Schedule): { title: string; body: string } => {
  const { recipe, repository, body = '' } = schedule;
  return {
    title:
      repository === undefined ? `Scheduled ${recipe}` : `Scheduled ${recipe} in ${repository}`,
    body: repository === undefined ? body : body === '' ? repository : `${repository}\n${body}`,
  };
};

/** `zone`, or UTC when ICU rejects it: it reports Etc/Unknown when it cannot tell the machine's zone. */
const readableZone = (zone: string): string => {
  try {
    wallClock(0, zone);
    return zone;
  } catch {
    // Only a zone the formatter rejects throws here, with a RangeError.
    return 'UTC';
  }
};

/**
 * When the entry is next due, given when its last issue was opened (none: it was never opened) and
 * `now`, with `at` read as a wall-clock time in the IANA time zone `zone`. An entry never opened is
 * due at once; otherwise the days count from the last issue's day in the zone, and `on` moves them
 * forward to that weekday, so an issue the hourly read opened late does not drift the schedule.
 */
export const nextTime = (
  schedule: Schedule,
  last: Date | undefined,
  now: Date,
  zone: string,
): Date => {
  if (last === undefined) return now;
  const days = Number.parseInt(schedule.every, 10);
  const { on, at } = schedule;
  if (on === undefined && at === undefined) return new Date(last.getTime() + days * DAY_MS);
  const readable = readableZone(zone);
  // The wall clock of the last issue's day, at midnight, as a UTC time.
  const wall = wallClock(last.getTime(), readable);
  let day = wall - (wall % DAY_MS) + days * DAY_MS;
  if (on !== undefined) {
    day += ((WEEKDAYS.indexOf(on) - new Date(day).getUTCDay() + 7) % 7) * DAY_MS;
  }
  const minutes = at === undefined ? 0 : Number(at.slice(0, 2)) * 60 + Number(at.slice(3));
  return new Date(fromWallClock(day + minutes * 60_000, readable));
};

/** What `foedrum status` names an entry by. */
const entryText = (schedule: Schedule): string => {
  const { recipe, every, on, at, repository } = schedule;
  return [
    `schedule ${recipe}`,
    repository === undefined ? '' : ` in ${repository}`,
    ` every ${every}`,
    on === undefined ? '' : ` on ${on}`,
    at === undefined ? '' : ` at ${at}`,
  ].join('');
};

/** The line `foedrum status` shows for an entry whose next time is `next`. */
export const scheduleLine = (schedule: Schedule, next: Date): string =>
  `${entryText(schedule)}: next ${utcMinute(next.toISOString())}`;

/** The newest issue of each entry, in their order: the label of each is read once. */
const lastIssues = async (
  schedules: readonly Schedule[],
  issues: Pick<ScheduleIssues, 'list'>,
  signal?: AbortSignal,
): Promise<(ScheduleIssue | undefined)[]> => {
  const listed = new Map<string, readonly ScheduleIssue[]>();
  const lasts: (ScheduleIssue | undefined)[] = [];
  for (const schedule of schedules) {
    const label = labelOf(schedule);
    let all = listed.get(label);
    if (all === undefined) {
      all = await issues.list(label, signal);
      listed.set(label, all);
    }
    const { title } = scheduleText(schedule);
    lasts.push(newestOf(all.filter((issue) => issue.title === title)));
  }
  return lasts;
};

const dueAt = (
  schedule: Schedule,
  last: ScheduleIssue | undefined,
  now: Date,
  zone: string,
): Date => nextTime(schedule, last === undefined ? undefined : new Date(last.created), now, zone);

/** One line for each entry, in their order: reads the issues of each label once. */
export const scheduleLines = async (
  schedules: readonly Schedule[],
  issues: Pick<ScheduleIssues, 'list'>,
  now: Date,
  zone: string,
  signal?: AbortSignal,
): Promise<string[]> => {
  const lasts = await lastIssues(schedules, issues, signal);
  return schedules.map((schedule, index) => {
    const last = lasts[index];
    // An open issue holds the entry off, as `check` has it: its time may be long past.
    return last?.state === 'open'
      ? `${entryText(schedule)}: waits for #${last.number} to close`
      : scheduleLine(schedule, dueAt(schedule, last, now, zone));
  });
};

export interface SchedulesOptions {
  schedules: readonly Schedule[];
  issues: ScheduleIssues;
  clock: () => Date;
  /** The IANA time zone of the machine. */
  zone: string;
  /** Stops a read or an open underway. */
  signal: AbortSignal;
  /** The issue it opened for an entry. */
  opened: (schedule: Schedule, issue: number) => void;
  /** A read or an open that failed: nothing opens, and the next read tries again. */
  failed: (error: unknown) => void;
}

export interface Schedules {
  /** Starts a read, and the opens that are due, unless one runs or the last began within the hour. */
  poll(): void;
  /** Settles once the read underway, if any, has. */
  settled(): Promise<void>;
}

export const createSchedules = (options: SchedulesOptions): Schedules => {
  const { issues, clock, zone, signal } = options;
  let underway: Promise<void> | undefined;
  let next = Number.NEGATIVE_INFINITY;
  const check = async (): Promise<void> => {
    // One list for the whole read, so each entry keeps its last issue's place.
    const { schedules } = options;
    const lasts = await lastIssues(schedules, issues, signal);
    const now = clock();
    for (const [index, schedule] of schedules.entries()) {
      const last = lasts[index];
      // An open issue holds the entry off, however long ago its time passed.
      if (last?.state === 'open' || dueAt(schedule, last, now, zone).getTime() > now.getTime()) {
        continue;
      }
      const { title, body } = scheduleText(schedule);
      options.opened(schedule, await issues.open(labelOf(schedule), title, body, signal));
    }
  };
  return {
    poll: () => {
      const at = clock().getTime();
      if (underway !== undefined || at < next) return;
      next = at + READ_EVERY_MS;
      underway = check()
        // A read or an open the stop ended is no failure.
        .catch((error: unknown) => {
          if (!signal.aborted) options.failed(error);
        })
        .finally(() => {
          underway = undefined;
        });
    },
    settled: async () => {
      await underway;
    },
  };
};
