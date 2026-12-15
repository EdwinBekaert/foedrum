// The schedules of foedrum.jsonc: each entry opens a Brewery issue labelled recipe:<recipe> when it
// is due. Serve keeps no date: the issues it opened are its own record, found by the next read.

/** A weekday as an entry's `on` names it. */
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

/** An entry of foedrum.jsonc's `schedules`. */
export interface Schedule {
  /** The recipe whose issue it opens. */
  recipe: string;
  /** A whole number of days: `7d`. */
  every: string;
  on?: Weekday;
  /** A local time, `HH:MM`. */
  at?: string;
  /** The target repository, `owner/name`, written on the first line of the issue. */
  repository?: string;
  /** The text of the issue after that line. */
  body?: string;
}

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

/** The title and the text of the issue an entry opens. */
export const scheduleText = (_schedule: Schedule): { title: string; body: string } => {
  throw new Error('not implemented');
};

/**
 * When the entry is next due, given when its last issue was opened (none: it was never opened) and
 * `now`, with `at` read as a wall-clock time in the IANA time zone `zone`.
 */
export const nextTime = (
  _schedule: Schedule,
  _last: Date | undefined,
  _now: Date,
  _zone: string,
): Date => {
  throw new Error('not implemented');
};

/** The line `foedrum status` shows for an entry whose next time is `next`. */
export const scheduleLine = (_schedule: Schedule, _next: Date): string => {
  throw new Error('not implemented');
};

/** One line for each entry, in their order: reads the issues of each label once. */
export const scheduleLines = async (
  _schedules: readonly Schedule[],
  _issues: Pick<ScheduleIssues, 'list'>,
  _now: Date,
  _zone: string,
  _signal?: AbortSignal,
): Promise<string[]> => {
  throw new Error('not implemented');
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

export const createSchedules = (_options: SchedulesOptions): Schedules => {
  throw new Error('not implemented');
};
