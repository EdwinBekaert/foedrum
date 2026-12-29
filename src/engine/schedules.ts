// The schedules of foedrum.jsonc: each entry opens a Brewery issue labelled
// recipe:<recipe> when it is due. Serve keeps no date: the issues it opened are its own record, found
// by the next read, so a crash after an open opens no second, and a time missed while serve was
// stopped opens one issue, since the next time counts from the last issue's opening. An entry with
// `after` waits for the other entry's issue too (docs/design/recipes/configuration.md).

import type { Schedule } from '../schemas/brewery-config.ts';
import { askingOf, type State } from './fold.ts';
import { createHourlyPoller, type HourlyPoller } from './hourly-poller.ts';
import { type RecipeDuties, recipeVersion } from './recipes.ts';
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

const DAY_MS = 86_400_000;

/** How old an issue gets before it no longer holds off an entry that runs after its entry. */
const HOLDS_MS = 28 * DAY_MS;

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

/** The issue opened last, by its time, wherever the code host lists it. */
const newestOf = (issues: readonly ScheduleIssue[]): ScheduleIssue | undefined =>
  issues.reduce<ScheduleIssue | undefined>(
    (newest, issue) =>
      newest === undefined || Date.parse(issue.created) > Date.parse(newest.created)
        ? issue
        : newest,
    undefined,
  );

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

/**
 * Whether the batch of Brewery issue `issue` on the recipe `recipe`, one that learns, has asked its
 * list: it is Stuck with its question, or was and a person has answered since, which serve's hourly
 * read may not have seen. A batch that ended without a question (no proposal kept, or cancelled) has
 * nothing more to ask.
 */
export const learningAsked = (state: State, issue: number, recipe: string): boolean =>
  [...state.batches.values()].some(
    (batch) =>
      batch.issue === issue &&
      batch.repo === undefined &&
      recipeVersion(batch.recipe?.name ?? '').name === recipe &&
      (askingOf(batch.lane) !== undefined ||
        batch.lane.kind === 'on_tap' ||
        batch.lane.kind === 'cancelled' ||
        batch.stops?.some((stop) => stop.reason.kind === 'needs_input')),
  );

/**
 * Where in `schedules` the entry each one runs after is: another entry, of the recipe `after` names
 * and the same repository.
 */
const entriesBefore = (schedules: readonly Schedule[]): (number | undefined)[] =>
  schedules.map(({ after, repository }, index) => {
    const found = schedules.findIndex(
      (other, at) =>
        at !== index &&
        other.recipe === after &&
        other.repository?.toLowerCase() === repository?.toLowerCase(),
    );
    return found === -1 ? undefined : found;
  });

/** The entries with their places, each after the entry it runs after. */
const inTurn = (schedules: readonly Schedule[]): [number, Schedule][] => {
  const before = entriesBefore(schedules);
  const entries = [...schedules.entries()];
  const taken = new Set<number>();
  const take = ([index, schedule]: [number, Schedule]): [number, Schedule][] => {
    if (taken.has(index)) return [];
    taken.add(index);
    const at = before[index];
    return [...entries.filter(([other]) => other === at).flatMap(take), [index, schedule]];
  };
  return entries.flatMap(take);
};

/**
 * What each entry still waits for from the entry it runs after, in words, or undefined. A newer issue
 * there than the entry's own is a cycle under way: the entry opens once that issue's batch has asked,
 * or the issue is closed or 28 days old, so a learning that never asks never holds a cleanup off.
 */
const holds = (
  schedules: readonly Schedule[],
  lasts: readonly (ScheduleIssue | undefined)[],
  now: Date,
  asked: SchedulesOptions['asked'],
): ((index: number) => string | undefined) => {
  const before = entriesBefore(schedules);
  return (index) => {
    const after = schedules[index]?.after;
    if (after === undefined) return undefined;
    const at = before[index];
    const other = at === undefined ? undefined : lasts[at];
    const own = lasts[index];
    if (
      other === undefined ||
      (own !== undefined && Date.parse(other.created) <= Date.parse(own.created))
    ) {
      return `the next ${after} issue`;
    }
    const free =
      other.state === 'closed' ||
      now.getTime() - Date.parse(other.created) >= HOLDS_MS ||
      asked?.(other.number, after) === true;
    return free ? undefined : `the ${after} issue #${other.number}`;
  };
};

/**
 * Why the entries of `schedules` do not put each cleanup after what learns from the batches it
 * archives, one line each: an `after` that names no other entry, a cleanup entry that runs after no
 * learning recipe's while the Brewery has one, and entries that wait for each other.
 */
export const scheduleOrderProblems = (
  schedules: readonly Schedule[],
  { cleanup, learning }: RecipeDuties,
): string[] => {
  const before = entriesBefore(schedules);
  /** The entries of the circle `start` is in, or none. */
  const circleOf = (start: number): number[] => {
    const walked = [start];
    for (let at = before[start]; at !== undefined; at = before[at]) {
      if (at === start) return walked;
      if (walked.includes(at)) return [];
      walked.push(at);
    }
    return [];
  };
  return schedules.flatMap(({ recipe, after }, index) => {
    const entry = `foedrum.jsonc: schedules[${index}] of the recipe "${recipe}"`;
    const at = before[index];
    if (after !== undefined && at === undefined) {
      return [
        `${entry} has "after": "${after}", which names no other entry of the same repository: name one, or leave "after" out`,
      ];
    }
    const prior = at === undefined ? undefined : schedules[at]?.recipe;
    const [learner] = learning;
    if (
      cleanup.includes(recipe) &&
      learner !== undefined &&
      (prior === undefined || !learning.includes(prior))
    ) {
      return [
        `${entry}, which cleans up, does not run after a learning recipe: add "after": "${learner}", with an entry of ${learner} for the same repository`,
      ];
    }
    const circle = circleOf(index);
    // Said once, by its first entry.
    if (circle.length === 0 || Math.min(...circle) !== index) return [];
    const names = circle.map((each) => schedules[each]?.recipe).join(', ');
    return [
      `foedrum.jsonc: the schedules entries of ${names} wait for each other through "after", in a circle: take one "after" out`,
    ];
  });
};

/**
 * The entry to add for each cleanup or learning recipe that no entry of `schedules` opens: no built-in
 * timer opens their issues. A cleanup's runs after the learning entry, on its repository.
 */
export const missingSchedules = (
  schedules: readonly Schedule[],
  { cleanup, learning }: RecipeDuties,
): { what: string; fix: string }[] => {
  const [first] = learning;
  const learner =
    schedules.find((each) => learning.includes(each.recipe)) ??
    (first === undefined ? undefined : { recipe: first, repository: undefined });
  return [...new Set([...learning, ...cleanup])]
    .filter((recipe) => !schedules.some((each) => each.recipe === recipe))
    .map((recipe) => {
      const waits = cleanup.includes(recipe) ? learner : undefined;
      const fields = Object.entries({
        recipe,
        every: '28d',
        after: waits?.recipe,
        repository: waits?.repository,
      })
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => `"${key}": ${JSON.stringify(value)}`);
      return {
        what: `foedrum.jsonc has no schedule for the ${recipe} recipe`,
        fix: `add { ${fields.join(', ')} } under "schedules": no issue of the recipe opens without it`,
      };
    });
};

/** One line for each entry, in their order: reads the issues of each label once. */
export const scheduleLines = async (
  schedules: readonly Schedule[],
  issues: Pick<ScheduleIssues, 'list'>,
  now: Date,
  zone: string,
  signal?: AbortSignal,
  asked?: SchedulesOptions['asked'],
): Promise<string[]> => {
  const lasts = await lastIssues(schedules, issues, signal);
  const held = holds(schedules, lasts, now, asked);
  return schedules.map((schedule, index) => {
    const last = lasts[index];
    // An open issue holds the entry off, as `check` has it: its time may be long past.
    if (last?.state === 'open') return `${entryText(schedule)}: waits for #${last.number} to close`;
    const waits = held(index);
    return waits === undefined
      ? scheduleLine(schedule, dueAt(schedule, last, now, zone))
      : `${entryText(schedule)}: waits for ${waits}`;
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
  /**
   * Whether the batch of Brewery issue `issue` on the recipe `recipe` has asked its list or ended,
   * which an entry that runs after that recipe's waits for.
   */
  asked?: (issue: number, recipe: string) => boolean;
  /** The issue it opened for an entry. */
  opened: (schedule: Schedule, issue: number) => void;
  /** A read or an open that failed: nothing opens, and the next read tries again. */
  failed: (error: unknown) => void;
}

/** A read makes the opens that are due. */
export const createSchedules = (options: SchedulesOptions): HourlyPoller => {
  const { issues, clock, zone, signal, failed } = options;
  const check = async (): Promise<void> => {
    // One list for the whole read, so each entry keeps its last issue's place.
    const { schedules } = options;
    const lasts = await lastIssues(schedules, issues, signal);
    const now = clock();
    const held = holds(schedules, lasts, now, options.asked);
    for (const [index, schedule] of inTurn(schedules)) {
      const last = lasts[index];
      // An open issue holds the entry off, however long ago its time passed.
      if (last?.state === 'open' || dueAt(schedule, last, now, zone).getTime() > now.getTime()) {
        continue;
      }
      if (held(index) !== undefined) continue;
      const { title, body } = scheduleText(schedule);
      const number = await issues.open(labelOf(schedule), title, body, signal);
      // The entry that runs after this one waits for this issue, not for the one before it.
      lasts[index] = { number, title, state: 'open', created: now.toISOString() };
      options.opened(schedule, number);
    }
  };
  return createHourlyPoller({ check, clock, signal, failed });
};
