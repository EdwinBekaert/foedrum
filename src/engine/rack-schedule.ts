// The learning and rack issues every 4 weeks (ADR 1191): serve reads the Brewery's issues labelled
// recipe:rack and recipe:repitch, open or closed, at its start and then at most once an hour. At the
// 4-weekly time, when there is no rack issue and the Brewery's oldest batch was ordered 28 days ago
// or more, or the newest rack issue was opened 28 days ago or more and none is open, it opens a
// learning issue; once that learning batch has asked its list or ended, or its issue is closed or 28
// days old, it opens the rack issue. Serve keeps no date: the issues it opened are its own record,
// found by the next read, so a crash after an open opens no second.

import { askingOf, type State } from './fold.ts';
import type { Recipe } from './recipes.ts';
import { TASTING_DAYS } from './tasting-suggestions.ts';

/** The label of the issue serve opens, which the intake routes to the rack recipe. */
export const RACK_LABEL = 'recipe:rack';

/** The recipe that learns from the batches, and the label of the issue serve opens for it. */
const LEARNING_RECIPE = 'repitch';
export const LEARNING_LABEL = `recipe:${LEARNING_RECIPE}`;

/**
 * 4 weeks, fixed: how long after the newest rack issue serve opens the next learning issue, and how
 * old an unanswered learning issue gets before it no longer holds the rack issue off.
 */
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

/**
 * Whether the learning batch of Brewery issue `issue` has asked its list: it is Stuck with its
 * question, or was and a person has answered since, which serve's hourly read may not have seen.
 * A batch that ended without a question (no proposal kept, or cancelled) has nothing more to ask.
 */
export const learningAsked = (state: State, issue: number): boolean =>
  [...state.batches.values()].some(
    (batch) =>
      batch.issue === issue &&
      batch.repo === undefined &&
      batch.recipe?.name === LEARNING_RECIPE &&
      (askingOf(batch.lane) !== undefined ||
        batch.lane.kind === 'on_tap' ||
        batch.lane.kind === 'cancelled' ||
        batch.stops?.some((stop) => stop.reason.kind === 'needs_input')),
  );

/** Whether `at` was 28 days or more before `now`. */
const fourWeeksBefore = (at: string, now: Date): boolean =>
  now.getTime() - Date.parse(at) >= RACK_EVERY_MS;

/**
 * Whether serve opens a learning issue at the 4-weekly time, given every rack issue there is and
 * when the Brewery's oldest batch was ordered: the first waits until that batch is 4 weeks old, and
 * none comes before a batch.
 */
const rackDue = (issues: readonly RackIssue[], oldest: string | undefined, now: Date): boolean =>
  issues.length === 0
    ? oldest !== undefined && fourWeeksBefore(oldest, now)
    : issues.every((issue) => issue.state === 'closed' && fourWeeksBefore(issue.created, now));

/** The issue opened last, by its time, wherever the code host lists it. */
const newestOf = <T extends RackIssue>(issues: readonly T[]): T | undefined =>
  issues.reduce<T | undefined>(
    (newest, issue) =>
      newest === undefined || Date.parse(issue.created) > Date.parse(newest.created)
        ? issue
        : newest,
    undefined,
  );

/**
 * What serve opens now. A learning issue newer than every rack issue is a cycle under way, while no
 * rack issue is open: the rack issue comes once its batch has asked its list, or when the learning
 * issue is closed or 28 days old, so a learning that never asks never holds the cleanup off.
 * Otherwise the rack issues give the 4-weekly time.
 */
const dueNow = (
  racks: readonly RackIssue[],
  learnings: readonly LearningIssue[],
  options: Pick<RackScheduleOptions, 'asked' | 'oldest'>,
  now: Date,
): 'learning' | 'rack' | undefined => {
  const learning = newestOf(learnings);
  const rack = newestOf(racks);
  if (
    learning !== undefined &&
    (rack === undefined || Date.parse(learning.created) > Date.parse(rack.created))
  ) {
    if (racks.some((issue) => issue.state === 'open')) return undefined;
    return options.asked(learning.number) ||
      learning.state === 'closed' ||
      fourWeeksBefore(learning.created, now)
      ? 'rack'
      : undefined;
  }
  return rackDue(racks, options.oldest(), now) ? 'learning' : undefined;
};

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
      case 'writeLearnings':
      case 'writeReport':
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

/** The learning issue's title and body. */
const LEARNING_ISSUE = {
  title: 'Learn from the batches',
  body: [
    'Foedrum opens this issue every 4 weeks. Once you give your go, the repitch recipe reads the batches the Brewery holds and asks you which of its lessons the Brewery keeps.',
    '',
    'Once it has asked, Foedrum opens the rack issue: you may answer the list later, the cleanup does not wait for it.',
    '',
    "Nothing runs until you run `foedrum approve <n>` with this issue's number. To skip this learning, close the issue: the cleanup (rack) still comes, and the next learning issue opens 4 weeks after it.",
  ].join('\n'),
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
  const { issues, learning, rack, clock, signal } = options;
  let underway: Promise<void> | undefined;
  let next = Number.NEGATIVE_INFINITY;
  const check = async (): Promise<void> => {
    const racks = await issues.list(signal);
    const due = dueNow(racks, await learning.list(signal), options, clock());
    if (due === 'learning') {
      const { title, body } = LEARNING_ISSUE;
      options.openedLearning(await learning.open(title, body, signal));
    } else if (due === 'rack') {
      const { title, body } = rackIssueText(rack);
      options.opened(await issues.open(title, body, signal));
    }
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
