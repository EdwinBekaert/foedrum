// The rack issue every 4 weeks: serve reads the Brewery's issues labelled recipe:rack,
// open or closed, at its start and then at most once an hour, and opens one when there is none and
// the Brewery's oldest batch was ordered 28 days ago or more, or the newest was opened 28 days ago
// or more and none is open. Serve keeps no date: the issue it opened is its own record, found open
// by the next read, so a crash after the open opens no second.

import type { State } from './fold.ts';
import type { Recipe } from './recipes.ts';
import { TASTING_DAYS } from './tasting-suggestions.ts';

/** The label of the issue serve opens, which the intake routes to the rack recipe. */
export const RACK_LABEL = 'recipe:rack';

/** How long after the newest rack issue serve opens the next one: 4 weeks, fixed. */
const RACK_EVERY_MS = 28 * 86_400_000;

/** How long between serve's reads of the rack issues. */
const RACK_READ_EVERY_MS = 3_600_000;

/** A Brewery issue labelled recipe:rack, as the code host lists it. */
export interface RackIssue {
  state: 'open' | 'closed';
  /** When it was opened, ISO 8601. */
  created: string;
}

/** The Brewery's rack issues on the code host. Every call stops when `signal` aborts. */
export interface RackIssues {
  /** Every issue labelled recipe:rack, open or closed, without pull requests. */
  list(signal?: AbortSignal): Promise<readonly RackIssue[]>;
  /** Opens an issue labelled recipe:rack; its number. */
  open(title: string, body: string, signal?: AbortSignal): Promise<number>;
}

/** A Brewery issue labelled recipe:repitch, as the code host lists it. */
export interface LearningIssue extends RackIssue {
  number: number;
}

/** The Brewery's learning issues on the code host. Every call stops when `signal` aborts. */
export interface LearningIssues {
  /** Every issue labelled recipe:repitch, open or closed, without pull requests. */
  list(signal?: AbortSignal): Promise<readonly LearningIssue[]>;
  /** Opens an issue labelled recipe:repitch; its number. */
  open(title: string, body: string, signal?: AbortSignal): Promise<number>;
}

/** Whether the learning batch of Brewery issue `issue` has asked its list: it is Stuck with its question. */
export const learningAsked = (_state: State, _issue: number): boolean => {
  throw new Error('not implemented');
};

/** Whether `at` was 28 days or more before `now`. */
const fourWeeksBefore = (at: string, now: Date): boolean =>
  now.getTime() - Date.parse(at) >= RACK_EVERY_MS;

/**
 * Whether serve opens a rack issue now, given every one there is and when the Brewery's oldest
 * batch was ordered: the first waits until that batch is 4 weeks old, and none comes before a batch.
 */
const rackDue = (issues: readonly RackIssue[], oldest: string | undefined, now: Date): boolean =>
  issues.length === 0
    ? oldest !== undefined && fourWeeksBefore(oldest, now)
    : issues.every((issue) => issue.state === 'closed' && fourWeeksBefore(issue.created, now));

const UNITS = [
  [86_400_000, 'day'],
  [3_600_000, 'hour'],
  [60_000, 'minute'],
  [1_000, 'second'],
] as const;

/** A step's `olderThan` in words, in the largest unit it is a whole number of: `90 days`. */
const inWords = (ms: number): string => {
  const [size, unit] = UNITS.find(([each]) => ms % each === 0) ?? UNITS[3];
  const count = ms / size;
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
};

/** The rack issue's title and body, naming what the Brewery's own rack steps do. */
const rackIssueText = (rack: Recipe): { title: string; body: string } => {
  const does = rack.steps.flatMap((stepId) => {
    const olderThan = rack.olderThan(stepId);
    const age = olderThan === undefined ? '' : ` older than ${inWords(olderThan)}`;
    const action = rack.action(stepId);
    switch (action) {
      case 'archive':
        return [
          `- it archives the finished batches whose newest attempt is ${TASTING_DAYS} days old on the state branch,`,
        ];
      case 'deleteArchives':
        return [`- it deletes archive folders${age},`];
      case 'deleteTemporary':
        return [`- it deletes temporary files in .foedrum/tmp/${age},`];
      // A gate, a brewer step and an action rack has not are no cleanup to name.
      case 'gate':
      case 'openPullRequest':
      case undefined:
        return [];
      default: {
        const unknown: never = action;
        throw new Error(`Unknown action ${String(unknown)}`);
      }
    }
  });
  const body = [
    'Foedrum opens this issue every 4 weeks. Once you give your go, the rack recipe cleans up the Brewery:',
    '',
    ...does,
    '',
    "Nothing runs until you run `foedrum approve <n>` with this issue's number. To skip this cleanup, close the issue: the next one opens 4 weeks after this one was opened.",
  ].join('\n');
  return { title: 'Rack: clean up the Brewery', body };
};

export interface RackScheduleOptions {
  issues: RackIssues;
  /** The Brewery's learning issues. */
  learning: LearningIssues;
  /** Whether the learning batch of Brewery issue `issue` has asked its list. */
  asked: (issue: number) => boolean;
  /** When the Brewery's oldest batch in the store was ordered, ISO 8601; undefined with none. */
  oldest: () => string | undefined;
  /** The Brewery's rack recipe, whose steps the issue names. */
  rack: Recipe;
  clock: () => Date;
  /** Stops a read or an open underway. */
  signal: AbortSignal;
  /** The rack issue it opened. */
  opened: (issue: number) => void;
  /** The learning issue it opened. */
  openedLearning: (issue: number) => void;
  /** A read or an open that failed: nothing opens, and the next read tries again. */
  failed: (error: unknown) => void;
}

export interface RackSchedule {
  /** Starts a read, and an open when one is due, unless one runs or the last began within the hour. */
  poll(): void;
  /** Settles once the read underway, if any, has. */
  settled(): Promise<void>;
}

export const createRackSchedule = (options: RackScheduleOptions): RackSchedule => {
  const { issues, rack, clock, signal } = options;
  let underway: Promise<void> | undefined;
  let next = Number.NEGATIVE_INFINITY;
  const check = async (): Promise<void> => {
    if (!rackDue(await issues.list(signal), options.oldest(), clock())) return;
    const { title, body } = rackIssueText(rack);
    options.opened(await issues.open(title, body, signal));
  };
  return {
    poll: () => {
      const at = clock().getTime();
      if (underway !== undefined || at < next) return;
      next = at + RACK_READ_EVERY_MS;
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
