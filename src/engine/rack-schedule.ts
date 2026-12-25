// The rack issue: serve reads the Brewery's issues labelled recipe:rack and recipe:repitch,
// open or closed, at its start and then at most once an hour. Once the newest learning issue's batch
// has asked its list or ended, or its issue is closed or 28 days old, and no rack issue is open, it
// opens the rack issue. The learning issue is a schedule of foedrum.jsonc's. Serve keeps no
// date: the issues it opened are its own record, found by the next read, so a crash after an open
// opens no second.

import { askingOf, type State } from './fold.ts';
import type { Recipe } from './recipes.ts';
import { TASTING_DAYS } from './tasting-suggestions.ts';

/** The label of the issue serve opens, which the intake routes to the rack recipe. */
export const RACK_LABEL = 'recipe:rack';

/** The recipe that learns from the batches, and the label of its issues, which a schedule opens. */
const LEARNING_RECIPE = 'repitch';
export const LEARNING_LABEL = `recipe:${LEARNING_RECIPE}`;

/** 4 weeks, fixed: how old an unanswered learning issue gets before it no longer holds the rack issue off. */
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

/** The issue opened last, by its time, wherever the code host lists it. */
export const newestOf = <T extends RackIssue>(issues: readonly T[]): T | undefined =>
  issues.reduce<T | undefined>(
    (newest, issue) =>
      newest === undefined || Date.parse(issue.created) > Date.parse(newest.created)
        ? issue
        : newest,
    undefined,
  );

/**
 * Whether serve opens the rack issue now. A learning issue newer than every rack issue is a cycle
 * under way, while no rack issue is open: the rack issue comes once its batch has asked its list, or
 * when the learning issue is closed or 28 days old, so a learning that never asks never holds the
 * cleanup off.
 */
const rackDue = (
  racks: readonly RackIssue[],
  learnings: readonly LearningIssue[],
  asked: RackScheduleOptions['asked'],
  now: Date,
): boolean => {
  const learning = newestOf(learnings);
  const rack = newestOf(racks);
  if (
    learning === undefined ||
    (rack !== undefined && Date.parse(learning.created) <= Date.parse(rack.created)) ||
    racks.some((issue) => issue.state === 'open')
  ) {
    return false;
  }
  return (
    asked(learning.number) || learning.state === 'closed' || fourWeeksBefore(learning.created, now)
  );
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
      case 'writeFindings':
      case undefined:
        return [];
      default: {
        const unknown: never = action;
        throw new Error(`Unknown action ${String(unknown)}`);
      }
    }
  });
  const body = [
    'Foedrum opens this issue once a learning issue has asked its list, or is closed or 28 days old. Once you give your go, the rack recipe cleans up the Brewery:',
    '',
    ...does,
    '',
    "Nothing runs until you run `foedrum approve <n>` with this issue's number. To skip this cleanup, close the issue: the next one opens after the next learning issue.",
  ].join('\n');
  return { title: 'Rack: clean up the Brewery', body };
};

export interface RackScheduleOptions {
  issues: RackIssues;
  /** The Brewery's learning issues, which a schedule of foedrum.jsonc opens. */
  learning: LearningIssues;
  /** Whether the learning batch of Brewery issue `issue` has asked its list. */
  asked: (issue: number) => boolean;
  /** The Brewery's rack recipe, whose steps the issue names. */
  rack: Recipe;
  clock: () => Date;
  /** Stops a read or an open underway. */
  signal: AbortSignal;
  /** The rack issue it opened. */
  opened: (issue: number) => void;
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
  const { issues, learning, clock, signal } = options;
  let underway: Promise<void> | undefined;
  let next = Number.NEGATIVE_INFINITY;
  const check = async (): Promise<void> => {
    const racks = await issues.list(signal);
    if (rackDue(racks, await learning.list(signal), options.asked, clock())) {
      // Read at each open: the recipe follows its file.
      const { title, body } = rackIssueText(options.rack);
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
