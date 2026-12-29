// The intake (docs/design/intake/README.md). One pass, in this order:
// - records the end of each pull request of a batch on tap that merged or closed
//   (`pull_request.ended`), the fact a claimed batch's release waits for;
// - records the checks on each open pull request's head: since when it waits for them, and how
//   each one finished once they all have;
// - records each issue that names a reviewed pull request as one its review missed;
// - records as held each pull request marked ready that a person made a draft again, and lifts
//   the hold of each that is ready again;
// - checks each open pull request whose base's tip moved against that tip;
// - records the latest release of each repository a merged `release` blocker waits on, once it
//   holds a merge of every blocker waiting on it;
// - records each issue an approved plan no longer waits for: closed, or its links taken off;
// - walks one queue, in rank order and only up to the Brewery's free capacity: the Brewery's own
//   issues that carry a `recipe:<name>` label, which it orders as `<issue>-1`, the ready sub-orders
//   of its orders, which it orders as `<issue>-1` under their order's batch, and the candidates of
//   each repository with an intake filter, whose filter labels someone in `users` added last, read
//   from the events of each issue that passes every other check, which it claims and orders as
//   `<alias>-<issue>`, each Ordered until it is routed by its deadline, skipping what a recipe's
//   `concurrency` or the open-order limit holds, and an issue, a sub-order too, that an open issue
//   blocks on GitHub, whose links it reads only when its listing counts some;
// - then, within what is left of that capacity and the limits, orders each Dependabot bump of a
//   repository in `bumps` that GitHub proves, as `<alias>-<pull request>` at the head it read, and
//   starts the later round of a pull request a guest tasting reviewed, which Dependabot or someone
//   in `users` opened, once its new head is ready, green and quiet; a batch it ordered that stopped at a moved head is cancelled, for the next
//   order to take the new head;
// - routes every Ordered batch whose Brewery issue it read by that issue's one `recipe:<name>`
//   label, whoever ordered it: this pass, a pass killed before it routed, or a retry. A claimed
//   batch's Brewery issue is its order, never the target issue; with no label it is routed to the
//   Brewery's default recipe, as the router. A batch whose recipe brews its `concurrency` waits
//   Ordered.
// Everything it reads from the tracker is untrusted input; it decides nothing by asking a model.

import type { BreweryConfig } from '../schemas/brewery-config.ts';
import type { Event, OrderRef, PullRequestOrigin } from '../schemas/events.ts';
import { followedPullRequests } from './approved-plan.ts';
import {
  type BaseCheckRepository,
  checkBases,
  checkHandHead,
  readingTipsOnce,
} from './base-check.ts';
import { nextBatchId, targetBatchId } from './batch-id.ts';
import { defaultLeaseMs } from './batch-leases.ts';
import { replacementFor } from './broken-project.ts';
import { type IssueReplies, recordReplies } from './broken-replies.ts';
import {
  archivedFor,
  type BumpOrderReads,
  type ListedBump,
  movedBatchOf,
  openedByDependabot,
  orderedAt,
  startsByItself,
} from './bump-orders.ts';
import { breweryIssueOf, claimOfOrder, orderRefOf } from './claim-order-of.ts';
import {
  breweryNumberOf,
  dueStandingOf,
  mayBeOpenedBy,
  type OpeningClaim,
  openingClaims,
} from './claim-orders.ts';
import type { CommandLog } from './command-log.ts';
import { type EngineCommand, type HumanCommand, orderRefusal } from './decide.ts';
import { effectKey } from './effect-key.ts';
import { type Batch, emptyState, orderKey, type State } from './fold.ts';
import { skipsTasters } from './guest-tasting.ts';
import {
  type Blocker,
  type Claimant,
  type ClaimHost,
  type ClaimOutcome,
  claimIssue,
  groupedLabel,
  type IntakeFilter,
  isCandidate,
  type LabelAdded,
  mayBeCandidate,
  type PullRequestState,
  same,
  type TargetIssue,
  unapprovedLabels,
} from './issue-claims.ts';
import { checksGreen, pushTimes, quietPeriodMs, reviewed } from './later-rounds.ts';
import {
  type HoldingLink,
  holdText,
  type Limits,
  reposToRead,
  routeHold,
  type StartTally,
  startTally,
} from './limits.ts';
import { recordAwaited } from './merge-after.ts';
import { openingBatchOf } from './open-pull-requests-input.ts';
import { NEEDS_REFINEMENT, SUB_ORDER } from './plan-issues.ts';
import { freedKey, planWaits } from './plan-waits.ts';
import { type PullRequestCheckReader, recordChecks } from './pr-checks.ts';
import { type PullRequestReviewReader, recordReviews } from './pr-reviews.ts';
import {
  claimedPullRequestsOf,
  claimedPullRequestUrl,
  PULL_REQUEST_RECIPE,
  type PullRequestFacts,
} from './pull-request-claims.ts';
import { sentBackFrom } from './pull-request-fix.ts';
import { checkPairs } from './pull-request-pairs.ts';
import { hasSubOrdersLeft, type QueuedOrder, rankQueue } from './ranks.ts';
import { type PullRequestDrafts, recordDraftHolds, waitDraftOwed } from './ready-for-review.ts';
import { mergedOf, readySubOrders } from './ready-set.ts';
import { recipeLabels } from './recipe-labels.ts';
import type { Asked, Recipe, Recipes } from './recipes.ts';
import { type ReleaseReader, recordReleases } from './releases.ts';
import { type MissReader, recordMisses } from './review-misses.ts';
import { awaitsVerdict } from './review-verdict.ts';
import { askedOf, type Repositories, withReplaced } from './shelf.ts';
import { sameIssue } from './sub-issues.ts';

/**
 * What the intake reads: the open issues of a target repository (architecture §3.1's `Tracker`)
 * and how a pull request of a batch stands (its `CodeHost`). On GitHub both are one API.
 */
export interface TargetTracker {
  /**
   * The open issues of `repo`; pull requests may be among them. With `filter`, the code host may
   * leave out issues that do not pass it, but need not: the caller checks every issue again.
   * Stops when `signal` aborts.
   */
  issues(
    repo: string,
    filter?: IntakeFilter,
    signal?: AbortSignal,
  ): Promise<readonly TargetIssue[]>;
  /** How the pull request at `url` stands now. */
  pullRequest(url: string, signal?: AbortSignal): Promise<PullRequestState>;
  /** Each adding of a label to `repo#issue`, oldest first, from every page of its events. */
  labelsAdded(repo: string, issue: number, signal?: AbortSignal): Promise<readonly LabelAdded[]>;
  /** Each issue `repo#issue` is "blocked by", open or closed, from every page of its links. */
  blockers(repo: string, issue: number, signal?: AbortSignal): Promise<readonly Blocker[]>;
}

/** A repository whose issues the intake polls: its alias starts the batch ids of its issues. */
export interface IntakeRepository {
  repo: string;
  alias: string;
  filter: IntakeFilter;
}

/** What the intake reports instead of failing: it goes on with the next repository. */
export type IntakeNotice =
  | { kind: 'ordered'; repo: string; issue: number; batchId: string }
  /** `by`: the Brewery the claim's record names, or undefined when it cannot be read. */
  | { kind: 'taken'; repo: string; issue: number; by: string | undefined }
  | { kind: 'refused'; command: EngineCommand | HumanCommand; reason: string }
  /** An Ordered batch routed by its issue's `recipe:<name>` label. */
  | { kind: 'routed'; batchId: string; recipe: string }
  /** An Ordered batch whose label names no one recipe it can brew; reported once per reason. */
  | { kind: 'unrouted'; batchId: string; reason: string }
  /** An issue of the queue a limit holds; reported once per issue and reason. */
  | { kind: 'held'; repo: string; issue: number; reason: string }
  /** A candidate whose intake labels nobody in `users` added; once per issue and reason. */
  | { kind: 'unapproved'; repo: string; issue: number; reason: string }
  /** A release of a repository a `release` blocker waits on, recorded. */
  | { kind: 'released'; repo: string; version: string }
  /** A repository it could not list or claim in, or a pull request it could not read. */
  | { kind: 'failed'; what: string; error: unknown };

export interface IntakeOptions {
  log: CommandLog;
  /** The batch ids the state branch's archive holds, which no new batch takes. */
  archived?: () => ReadonlySet<string>;
  /**
   * The Brewery's owner/name: when given, a pass orders its labelled issues and routes the
   * Ordered batches by their labels, a claimed batch by its Brewery issue's.
   */
  brewery?: string;
  tracker: TargetTracker;
  claims: ClaimHost;
  claimant: Claimant;
  /**
   * The Brewery's `users` (architecture §10): who opens a Brewery order, and who adds a target
   * issue's intake labels.
   */
  authors: readonly string[];
  /** In the order the Brewery's config names them, which breaks a tie of arrival. */
  repositories: readonly IntakeRepository[];
  /** How many batches may be Ordered or Brewing at once. */
  capacity: number;
  /** A recipe's `concurrency` and the open-order limit; none by default. */
  limits?: Limits;
  /**
   * The Brewery's default recipe: `name`, which routes a claimed batch whose Brewery issue carries
   * no recipe label, or `refusal`, why it cannot run it, which keeps the batch waiting for a label
   * and is said once. A function says it for what the batch asks the shelf with. None by default:
   * such a batch waits for its label.
   */
  defaultRecipe?: { name: string; refusal?: string | ((asked: Asked) => string | undefined) };
  /** The recipe a claimed pull request with no recipe label is routed to; guest-tasting by default. */
  pullRequestRecipe?: string;
  clock: () => Date;
  report?: (notice: IntakeNotice) => void;
  /**
   * How long one pass may take: whole milliseconds, at most half the default batch lease (2.5
   * min), and that by default. A pass makes many requests, each with its own timeout, so it needs a
   * bound of its own. `serve` runs it beside the driver's ticks, never inside one, and the deadline
   * bounds how long a stop waits for it.
   */
  deadlineMs?: number;
  /**
   * The repositories whose open pull requests each pass checks against their base once its tip
   * moves; none by default, and none on a git without `merge-tree --write-tree`.
   */
  bases?: readonly BaseCheckRepository[];
  /**
   * The commit the base branch of `repo` is at on the remote now, which a route of an order of that
   * repository records.
   */
  baseOf?: (repo: string, signal?: AbortSignal) => Promise<string>;
  /**
   * What reads the checks on each open pull request's head, which each pass records once they
   * finish; none by default.
   */
  checks?: PullRequestCheckReader;
  /**
   * The name of the CI step of `repo` that runs its tests, when the repository names one, which the
   * checks it records read as `testStep` of `recordChecks`; none by default.
   */
  checkTestStep?: (repo: string) => string | undefined;
  /** As `followsHandPushes` of `recordChecks`. */
  followsHandPushes?: boolean | undefined;
  /**
   * What reads the reviews of each open pull request, which each pass records when those of
   * someone in `authors` that ask for changes change; none by default.
   */
  reviews?: PullRequestReviewReader;
  /**
   * What reads the issues of `repos` that may name a pull request a review missed, which each pass
   * records once a review finished; none by default.
   */
  misses?: { reader: MissReader; repos: readonly string[] };
  /**
   * What reads the comments of a Brewery issue, where each pass looks for a reply of someone in
   * `authors` to the question about a repository's broken files; none by default.
   */
  replies?: IssueReplies;
  /**
   * What reads whether an open pull request is a draft, by which each pass records a person's hold
   * of one Foedrum marked ready; none by default.
   */
  drafts?: Pick<PullRequestDrafts, 'isDraft'>;
  /**
   * The Brewery's recipes, which say whether a recorded review ends a brief `drafts` asks about;
   * without them, every recipe has a way back.
   */
  recipes?: Recipes;
  /** Every repository of the Brewery, with or without an intake filter, which the recipes are asked with. */
  breweryRepositories?: Repositories | undefined;
  /**
   * What reads the latest release of each repository a `release` blocker waits on, which each pass
   * records once it holds the blockers' merges; none by default.
   */
  releases?: ReleaseReader;
  /**
   * What a pass awaits after it ordered a batch and before it routes, while an Ordered batch waits
   * for its route: the driver's effects, so the issue shows the Ordered lane before its batch brews
   * in the same pass. Nothing by default.
   */
  ordered?: () => Promise<void>;
  /**
   * The issues a pass found in its queue, told before it walks them: a `held` notice comes once
   * while an issue stays in the queue, so an issue missing here is held no more. Nothing by default.
   */
  queued?: (issues: readonly { repo: string; issue: number }[]) => void;
  /**
   * The repositories whose Dependabot bumps each pass orders by itself once GitHub proves them
   * (`skipsTasters`), and what reads their pull requests; none by default. It starts the later round
   * of a pull request a guest tasting reviewed there too, which Dependabot or someone in `authors`
   * opened, once the head `checks` reads is green and
   * has been quiet for `guest`'s `laterRoundAfter`. Each is one of `repositories`.
   */
  bumps?: {
    reads: BumpOrderReads;
    repositories: readonly IntakeRepository[];
    /** The recipe pullRequestRecipe names, which sets how long a push must be quiet. */
    guest?: Recipe | undefined;
  };
}

/** The route of an issue with no recipe label to the Brewery's default recipe. */
export const DEFAULT_REASON = "the Brewery's default recipe, for an issue with no recipe label";

/** The route of a claimed pull request's batch to the recipe that reviews it. */
const PULL_REQUEST_REASON = 'the recipe that reviews a claimed pull request';

/** No recipe's concurrency and no open-order limit: only the Brewery's free capacity holds. */
const NO_LIMITS: Limits = { openOrders: Number.POSITIVE_INFINITY, recipe: () => undefined };

export interface Intake {
  /** One pass; it reports what it could not do and never rejects for it. */
  poll(): Promise<void>;
}

/** How many batches the Brewery can start now: `capacity` less its Ordered and Brewing batches. */
export const freeCapacity = (state: State, capacity: number): number => {
  if (!Number.isSafeInteger(capacity) || capacity < 0) {
    throw new RangeError(`The capacity must be a whole number of batches, got ${capacity}`);
  }
  let busy = 0;
  for (const { lane } of state.batches.values()) {
    if (lane.kind === 'ordered' || lane.kind === 'brewing') busy++;
  }
  return Math.max(0, capacity - busy);
};

/**
 * Whether the intake orders the Brewery's issue `issue`: open, not a pull request, opened by one
 * of `authors`, with a `recipe:<name>` label, and with no batch here in any lane. A sub-order is
 * ordered by its decomposition, and the order of a claimed issue by its claim, never by the
 * intake; an approved plan's sub-issue carries `foedrum:sub-order` from its opening, before its
 * decomposition is recorded.
 */
export const isBreweryOrder = (
  issue: TargetIssue,
  state: State,
  authors: readonly string[],
): boolean =>
  issue.state === 'open' &&
  !issue.pullRequest &&
  recipeLabels(issue.labels).length > 0 &&
  !issue.labels.some((label) => same(label, SUB_ORDER) || same(label, groupedLabel)) &&
  authors.some((author) => same(author, issue.author)) &&
  (state.orders.get(issue.number)?.batchIds.length ?? 0) === 0 &&
  !state.subOrders.has(issue.number) &&
  claimOfOrder(state, issue.number) === undefined;

/** The repositories of the config that name an intake filter, in the order it lists them. */
export const intakeRepositories = (config: BreweryConfig): IntakeRepository[] =>
  Object.entries(config.repositories).flatMap(([repo, { alias, intake }]) =>
    intake === undefined || alias === undefined ? [] : [{ repo, alias, filter: intake }],
  );

/** A repository's open issues, as a pass listed them: none when it could not. */
export interface Listing {
  repository: IntakeRepository;
  issues: readonly TargetIssue[];
}

/** An order of the pass's queue: a Brewery issue, or a target issue of `repository`. */
export interface QueuedIssue extends QueuedOrder {
  repository?: IntakeRepository;
  /** How many open issues its listing says it is "blocked by". */
  blockedBy: number;
  /**
   * A sub-order's blockers as its plan recorded them: those merged, which an open link no longer
   * holds it for, and those dropped, which a link holds it for though their issue closed.
   */
  planned?: { merged: readonly number[]; dropped: readonly number[] };
}

/** The links among `blockers` that hold the issue of `home`, as its plan recorded its blockers. */
const holdingLinks = (
  blockers: readonly Blocker[],
  home: string,
  planned: QueuedIssue['planned'],
): HoldingLink[] =>
  blockers.flatMap(({ repo, number, state }): HoldingLink[] => {
    const here = same(repo, home);
    const link = `${here ? '' : repo}#${number}`;
    if (here && planned?.dropped.includes(number)) return [{ link, state: 'dropped' }];
    if (state !== 'open' || (here && planned?.merged.includes(number))) return [];
    return [{ link, state: 'open' }];
  });

/**
 * The ready sub-orders the intake would order, each at its order's arrival and in its plan's
 * order: only while `listed` shows the order's issue and its own open, since a person who closed
 * either has dropped it.
 */
const subOrdersQueued = (state: State, listed: readonly TargetIssue[]): QueuedIssue[] => {
  const open = new Map(
    listed
      .filter((found) => found.state === 'open' && !found.pullRequest)
      .map((found) => [found.number, found]),
  );
  return readySubOrders(state).flatMap(({ order, issue, parentBatchId, plan }) => {
    const created = open.get(order)?.created;
    const listed = open.get(issue);
    if (created === undefined || listed === undefined) return [];
    // A sub-order waits for a person while it is marked, recipe label or not.
    if (listed.labels.some((label) => same(label, NEEDS_REFINEMENT))) return [];
    const subOrder = { issue, parentBatchId, ...(plan === undefined ? {} : { plan }) };
    const recorded = [...state.orders.values()]
      .flatMap(({ dependencies }) => dependencies)
      .filter((dependency) => dependency.subOrder === issue)
      .map((dependency) => dependency.blockedBy);
    const planned = {
      merged: recorded.filter((blocker) => mergedOf(state, blocker).length > 0),
      dropped: recorded.filter((blocker) => state.subOrders.get(blocker)?.dropped !== undefined),
    };
    // It sorts where a rank put its order: a claimed order's is its target issue, at its Brewery
    // issue's arrival.
    return [
      {
        order: orderRefOf(state, order),
        created,
        source: 0,
        subOrder,
        blockedBy: listed.blockedBy,
        planned,
      },
    ];
  });
};

/**
 * The issues of `repo` the intake leaves alone for the batches of this Brewery: those
 * whose latest batch, in any lane, is not a cancelled one whose claim is released. A cancel takes
 * the intake label off, so the issue starts over when a person puts it back; until the release is
 * done the claim ref is still ours and a new batch would lose it to that release. Every effect
 * counts, so a cancel whose release the driver will not run again keeps its issue left alone.
 */
export const brewedIn = (state: State, repo: string): Set<number> => {
  // The batches are in the order they were ordered, so the last of an issue is its latest.
  const latest = new Map<number, Batch>();
  for (const batch of state.batches.values()) {
    if (batch.repo !== undefined && same(batch.repo, repo)) latest.set(batch.issue, batch);
  }
  return new Set(
    [...latest.values()]
      .filter(
        (batch) =>
          batch.lane.kind !== 'cancelled' || dueStandingOf(state, batch, repo) !== 'released',
      )
      .map((batch) => batch.issue),
  );
};

/** What a pass or `foedrum rank` reads the labels added to its issues with. */
export interface LabelReads {
  claimant: Claimant;
  tracker: Pick<TargetTracker, 'labelsAdded'>;
  /** A read of `<repo>#<n>` that failed: its issue is left without its addings, so no candidate. */
  failed: (issue: string, error: unknown) => void;
}

/**
 * `listings` with the labels added to each issue that passes every other check of `isCandidate`,
 * one read of its events each: only those, since the read costs a request. An issue
 * whose read fails is left as it was listed, which no check takes as approved.
 */
export const withLabelsAdded = async (
  state: State,
  listings: readonly Listing[],
  reads: LabelReads,
  signal?: AbortSignal,
): Promise<Listing[]> => {
  const read: Listing[] = [];
  for (const { repository, issues } of listings) {
    const { repo, filter } = repository;
    const options = { filter, claimant: reads.claimant, brewed: brewedIn(state, repo) };
    const found: TargetIssue[] = [];
    for (const issue of issues) {
      // What was listed carries no addings: only this read gives them.
      const { labelsAdded: _, ...listed } = issue;
      if (signal?.aborted === true || !mayBeCandidate(listed, options)) {
        found.push(listed);
        continue;
      }
      try {
        found.push({
          ...listed,
          labelsAdded: await reads.tracker.labelsAdded(repo, issue.number, signal),
        });
      } catch (error) {
        reads.failed(`${repo}#${issue.number}`, error);
        found.push(listed);
      }
    }
    read.push({ repository, issues: found });
  }
  return read;
};

/** The title `listings` give `repo#issue`, or undefined when none lists it. */
const listedTitle = (
  listings: readonly Listing[],
  repo: string,
  issue: number,
): string | undefined =>
  listings
    .find(({ repository }) => same(repository.repo, repo))
    ?.issues.find(({ number }) => number === issue)?.title;

/**
 * The queue of one pass in rank order (docs/design/intake/ranking.md): the Brewery's issues the
 * intake would order, the ready sub-orders of its orders and the target issues it would claim, of
 * `repositories` in the order foedrum.jsonc lists them. `placed`: an order with sub-orders left
 * but none ready, which `rank` places at its arrival though no pass would order it now.
 */
export const intakeQueue = (
  state: State,
  listed: { brewery: readonly TargetIssue[]; repositories: readonly Listing[] },
  who: { authors: readonly string[]; claimant: Claimant },
  placed?: OrderRef,
  earlier?: State,
): QueuedIssue[] => {
  const { authors, claimant } = who;
  // While a claim's Brewery issue is not recorded, an issue of the claimant's it can be is not
  // told from it.
  const opening = openingClaims(state);
  // The title recorded at the claim; a claim ordered by hand has none, so the listing's.
  const titleOf = ({ repo, issue, title }: OpeningClaim): string | undefined =>
    title ?? listedTitle(listed.repositories, repo, issue);
  const mayBeClaims = (found: TargetIssue): boolean =>
    same(found.author, claimant.login) &&
    opening.some((claim) => mayBeOpenedBy(claim, found, titleOf(claim)));
  const orders: QueuedIssue[] = listed.brewery
    .filter((found) => !mayBeClaims(found) && isBreweryOrder(found, state, authors))
    .map((found) => ({
      order: { issue: found.number },
      created: found.created,
      source: 0,
      blockedBy: found.blockedBy,
    }));
  orders.push(...subOrdersQueued(state, listed.brewery));
  if (placed !== undefined && hasSubOrdersLeft(state, placed)) {
    const kept = breweryNumberOf(state, placed);
    const found = listed.brewery.find((each) => each.number === kept);
    const queued = orders.some(({ order }) => orderKey(order) === orderKey(placed));
    if (found?.state === 'open' && !queued) {
      const { created, blockedBy } = found;
      orders.push({ order: placed, created, source: 0, blockedBy });
    }
  }
  listed.repositories.forEach(({ repository, issues }, index) => {
    const { repo, filter } = repository;
    const brewed = brewedIn(state, repo);
    for (const issue of earlier === undefined ? [] : brewedIn(earlier, repo)) brewed.add(issue);
    for (const found of issues) {
      if (!isCandidate(found, { filter, claimant, brewed, authors })) continue;
      const order = { issue: found.number, repo };
      const { created, blockedBy } = found;
      orders.push({ order, created, source: index + 1, repository, blockedBy });
    }
  });
  // Once each: a listing whose pages shift while it is read can return an issue twice.
  const seen = new Set<string>();
  const once = orders.filter(({ order, subOrder }) => {
    const key = `${orderKey(order)} ${subOrder?.issue ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return rankQueue(once, state.ranks);
};

/** The event that records how a pull request of a batch ended. */
export type PullRequestEnded = Extract<Event, { type: 'pull_request.ended' }>;

/**
 * Reads each of `pullRequests` of `batch` with no recorded end, and records the end of each that
 * merged or closed. The intake's pass does it for every batch, and `foedrum brew` for the on-tap
 * batch it is given.
 */
export const recordEndsOf = async (
  batch: Batch,
  pullRequests: readonly string[],
  ends: {
    tracker: Pick<TargetTracker, 'pullRequest'>;
    record: (event: PullRequestEnded) => void;
    failed: (what: string, error: unknown) => void;
    clock: () => Date;
  },
  signal: AbortSignal,
): Promise<void> => {
  for (const pullRequest of pullRequests) {
    if (batch.pullRequestEnds?.[pullRequest] !== undefined) continue;
    let state: PullRequestState;
    try {
      state = await ends.tracker.pullRequest(pullRequest, signal);
    } catch (error) {
      ends.failed(`reading ${pullRequest}`, error);
      continue;
    }
    // A pass given up at its deadline records nothing more.
    if (state === 'open' || signal.aborted) continue;
    const at = ends.clock().toISOString();
    ends.record({ type: 'pull_request.ended', batchId: batch.id, pullRequest, state, at });
  }
};

export const createIntake = (options: IntakeOptions): Intake => {
  const { log, brewery, tracker, claims, claimant, authors, repositories, clock, capacity } =
    options;
  const most = defaultLeaseMs / 2;
  const {
    deadlineMs = most,
    bases = [],
    checks,
    checkTestStep,
    reviews,
    misses,
    replies,
    drafts,
    releases,
    limits = NO_LIMITS,
  } = options;
  // The latest update of each repository's issues read for misses; a new intake reads them again.
  const cursors = new Map<string, string>();
  const { defaultRecipe, bumps, pullRequestRecipe = PULL_REQUEST_RECIPE, baseOf } = options;
  const { archived = () => new Set<string>() } = options;
  if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > most) {
    throw new RangeError(
      `The deadline of an intake pass must be a whole number of milliseconds up to ${most}, got ${deadlineMs}`,
    );
  }
  // Checked once here, so that no poll rejects for it.
  freeCapacity(emptyState, capacity);
  // A report that throws must not stop the intake.
  const report = (notice: IntakeNotice): void => {
    try {
      options.report?.(notice);
    } catch {}
  };
  const issue = (command: EngineCommand | HumanCommand): boolean => {
    const decision = log.issue(command, clock());
    if (decision.kind === 'refused') report({ kind: 'refused', command, reason: decision.reason });
    return decision.kind === 'accepted';
  };

  /**
   * Records the end of each pull request of a batch on tap that merged or closed: a Brewery
   * issue's too, so its base is checked no more; of the pull request a batch brews a fix of,
   * Stuck or not, so its action pushes nothing to it; and of the one a batch claimed with
   * `foedrum pr`, unless the batch is cancelled: before it is on tap the end releases its claim
   * at once, and on tap it stops the read of its checks.
   */
  const endable = (batch: Batch): readonly string[] => {
    const { lane } = batch;
    if (lane.kind === 'cancelled') return [];
    return [
      ...claimedPullRequestsOf(batch),
      ...followedPullRequests(batch),
      ...(lane.kind === 'brewing' || lane.kind === 'stuck' ? sentBackFrom(batch) : []),
    ];
  };
  const recordEnds = async (signal: AbortSignal): Promise<void> => {
    const ends = {
      tracker,
      record: (event: PullRequestEnded) => issue({ kind: 'record', event }),
      failed: (what: string, error: unknown) => report({ kind: 'failed', what, error }),
      clock,
    };
    for (const batch of log.state().batches.values()) {
      await recordEndsOf(batch, endable(batch), ends, signal);
    }
  };

  /**
   * Orders up to `free` of the pass's queue in rank order: a Brewery issue as it is, a
   * target issue once this Brewery holds its claim. A claim another Brewery holds costs no
   * capacity; a claim the code host fails ends that repository's claims for this pass, since the
   * cause is likely a rate limit or lost access, not one issue, and the next pass tries again.
   * A pass that could not list every repository, `breweryRead` for the Brewery's, says nothing of
   * which issues left the queue: the unread ones would seem to have.
   */
  const orderQueue = async (
    breweryIssues: readonly TargetIssue[],
    free: number,
    signal: AbortSignal,
    breweryRead: boolean,
  ): Promise<number> => {
    const listings: Listing[] = [];
    let allRead = breweryRead;
    // A release a tick applies while the pass lists leaves a listing that still shows the label
    // against a state that no longer holds the issue: what was brewed before the listing is left
    // alone too.
    const earlier = log.state();
    for (const repository of repositories) {
      if (signal.aborted) return 0;
      const { repo, filter } = repository;
      try {
        listings.push({ repository, issues: await tracker.issues(repo, filter, signal) });
      } catch (error) {
        allRead = false;
        report({ kind: 'failed', what: `claiming in ${repo}`, error });
        listings.push({ repository, issues: [] });
      }
    }
    const read = await withLabelsAdded(
      log.state(),
      listings,
      { claimant, tracker, failed: unreadOnce },
      signal,
    );
    for (const { repository, issues } of read) {
      for (const found of issues) {
        if (found.labelsAdded === undefined) continue;
        unread.delete(`${repository.repo}#${found.number}`);
        const reason = unapprovedLabels(found, repository.filter, authors);
        if (reason !== undefined)
          sayOnce({ kind: 'unapproved', repo: repository.repo, issue: found.number, reason });
      }
    }
    const queue = intakeQueue(
      log.state(),
      { brewery: breweryIssues, repositories: read },
      { authors, claimant },
      undefined,
      earlier,
    );
    const found = queue.map(({ order, repository, subOrder }) => ({
      // A queue entry with no repository is a Brewery issue, which only a configured Brewery lists.
      repo: repository?.repo ?? String(brewery),
      issue: subOrder?.issue ?? order.issue,
    }));
    if (allRead) {
      forgetHeldOutside(found);
      options.queued?.(found);
    }
    const failed = new Set<IntakeRepository>();
    const now = clock().toISOString();
    // A repository's own version of a recipe has its own limit, which its files at its base say.
    const commits = new Map<string, string>();
    if (baseOf !== undefined) {
      for (const repo of reposToRead(log.state(), breweryIssues, queue, limits)) {
        try {
          commits.set(repo, await baseOf(repo, signal));
        } catch (error) {
          report({ kind: 'failed', what: `reading the base of ${repo}`, error });
        }
      }
    }
    // What a limit holds is skipped, keeps its place, and the walk goes on.
    const tally = startTally(log.state(), breweryIssues, limits, commits);
    let ordered = 0;
    for (const entry of queue) {
      const { order, repository, subOrder, blockedBy, planned } = entry;
      const home = repository?.repo ?? brewery ?? '';
      const number = subOrder?.issue ?? order.issue;
      // A pass given up at its deadline orders nothing: the next pass finds its claims as ours.
      if (ordered === free || signal.aborted) break;
      if (repository !== undefined && failed.has(repository)) continue;
      let hold = tally.hold(entry);
      // An issue "blocked by" an open issue waits and keeps its place, nothing written. A sub-order
      // whose plan names a dropped blocker is read though its listing counts none: the drop closed
      // that blocker's issue, and a link that is still there holds it. So is one of a plan approved
      // with --blocked-by: its listing may be older than the link that tick added.
      const approvedWaiting =
        subOrder?.plan !== undefined &&
        log.state().batches.get(subOrder.plan.batchId)?.approval?.blockedBy !== undefined;
      if (
        hold === undefined &&
        (blockedBy > 0 || (planned?.dropped.length ?? 0) > 0 || approvedWaiting)
      ) {
        const blockers = await blockersOf(home, number, signal);
        if (blockers === undefined) continue;
        const by = holdingLinks(blockers, home, planned);
        if (by.length > 0) hold = { kind: 'blocked', by };
      }
      if (hold !== undefined) {
        sayOnce({ kind: 'held', repo: home, issue: number, reason: holdText(hold) });
        continue;
      }
      if (repository === undefined) {
        const batchId = nextBatchId(log.state(), number, archived());
        const parent =
          subOrder === undefined
            ? {}
            : {
                parentBatchId: subOrder.parentBatchId,
                ...(subOrder.plan === undefined ? {} : { plan: subOrder.plan }),
              };
        if (issue({ kind: 'order', batchId, order: { issue: number }, ...parent })) {
          ordered++;
          tally.start(entry);
          report({ kind: 'ordered', repo: brewery ?? '', issue: number, batchId });
        }
        continue;
      }
      // A wind-down that came while the walk waited claims nothing more: its order would be refused
      // after the claim wrote on the code host.
      if (log.state().windDown !== undefined) break;
      const held = await claimHeld(repository, order.issue, now, signal);
      if (held === 'failed') failed.add(repository);
      if (held !== 'held') continue;
      if (signal.aborted) return ordered;
      const title = listedTitle(read, repository.repo, order.issue);
      if (orderClaimed(repository, order.issue, title === undefined ? {} : { title })) {
        ordered++;
        tally.start(entry);
      }
    }
    return ordered + (await orderBumps(free - ordered, tally, signal));
  };

  /**
   * Claims `repo#number`: `held` when this Brewery holds the claim now, `taken` when another one
   * does, said, and `failed` when the code host failed, said.
   */
  const claimHeld = async (
    { repo }: IntakeRepository,
    number: number,
    now: string,
    signal: AbortSignal,
  ): Promise<'held' | 'taken' | 'failed'> => {
    let outcome: ClaimOutcome;
    try {
      signal.throwIfAborted();
      outcome = await claimIssue(claims, {
        repo,
        issue: number,
        brewery: claimant.brewery,
        now,
        signal,
      });
    } catch (error) {
      report({ kind: 'failed', what: `claiming ${repo}#${number}`, error });
      return 'failed';
    }
    if (outcome.kind === 'taken') {
      report({ kind: 'taken', repo, issue: number, by: outcome.by });
      return 'taken';
    }
    return 'held';
  };

  /** Orders `repo#number`, whose claim this Brewery holds, as `<alias>-<number>`. */
  const orderClaimed = (
    { repo, alias }: IntakeRepository,
    number: number,
    more: { title?: string; claimedPullRequest?: PullRequestOrigin },
  ): boolean => {
    const batchId = targetBatchId(log.state(), alias, number, archived());
    const accepted = issue({ kind: 'order', batchId, order: { issue: number, repo }, ...more });
    if (accepted) report({ kind: 'ordered', repo, issue: number, batchId });
    return accepted;
  };

  // The reads of a pull request's facts or of a reviewed one's checks that failed, until one
  // succeeds: each said once.
  const bumpsUnread = new Set<string>();

  // When serve first read the head of each reviewed pull request: its push time.
  const pushedAt = pushTimes();

  /** Reports a read that failed once, until a read of the same `key` succeeds. */
  const bumpUnreadOnce = (key: string, what: string, error: unknown): void => {
    if (bumpsUnread.has(key)) return;
    bumpsUnread.add(key);
    report({ kind: 'failed', what, error });
  };

  /** Whether every check on `head` of the reviewed pull request finished and passed. */
  const headGreen = async (
    { repo, number }: { repo: string; number: number },
    head: string,
    signal: AbortSignal,
  ): Promise<boolean> => {
    if (checks === undefined) return false;
    const key = `checks of ${repo}#${number}`;
    try {
      const found = await checks.checks(claimedPullRequestUrl(repo, number), head, signal);
      bumpsUnread.delete(key);
      return checksGreen(found);
    } catch (error) {
      bumpUnreadOnce(key, `reading the checks of ${repo}#${number}`, error);
      return false;
    }
  };

  /** Ends a batch serve ordered that stopped at a moved head, signed `foedrum`. */
  const endMoved = (batchId: string): void => {
    issue({ kind: 'cancel', batchId, by: 'foedrum', via: 'terminal' });
  };

  /**
   * Orders by itself, up to `free` of them, the Dependabot bumps GitHub proves and the later round of
   * each pull request a guest tasting reviewed that Dependabot or someone in `authors` opened
   * (docs/design/intake/open-pull-requests.md): one
   * listing of each repository whose bumps it orders, and a read of each such pull request at a
   * head no batch recorded, of its facts for a bump. A batch it ordered that stopped at a moved head is
   * cancelled, once a reviewed pull request's or when a bump's new head is proven, which frees the
   * claim for a later pass to order that head. Anything a person ordered, or must answer, it
   * leaves alone.
   */
  const orderBumps = async (
    free: number,
    tally: StartTally,
    signal: AbortSignal,
  ): Promise<number> => {
    if (bumps === undefined) return 0;
    const quietMs = quietPeriodMs(bumps.guest);
    let ordered = 0;
    for (const repository of bumps.repositories) {
      if (signal.aborted) return ordered;
      const { repo, alias } = repository;
      let listed: readonly ListedBump[];
      try {
        listed = await bumps.reads.list(repo, signal);
      } catch (error) {
        report({ kind: 'failed', what: `listing the pull requests of ${repo}`, error });
        continue;
      }
      for (const found of listed) {
        // A pass given up at its deadline, or a wind-down that came while it waited, orders nothing.
        if (signal.aborted || log.state().windDown !== undefined) return ordered;
        const { number, head } = found;
        const order = { issue: number, repo };
        const name = `${repo}#${number}`;
        const before = log.state();
        // Serve starts the next round of a reviewed pull request Dependabot or someone in `users`
        // opened, and the first of a bump Dependabot opened. Each head of any other pull request is a
        // person's to approve, and a round of it that stopped at a moved head is theirs to end.
        const later = reviewed(before, repo, number);
        if (!(later ? startsByItself(found, authors) : openedByDependabot(found))) continue;
        if (
          orderedAt(before, repo, number, head) ||
          archivedFor(before, archived(), alias, number)
        ) {
          continue;
        }
        const pushed = later ? pushedAt(name, head, clock().getTime()) : 0;
        const moved = movedBatchOf(before, repo, number);
        // A reviewed pull request's round that stopped at a moved head ends; the next pass starts
        // the round of the new head once it is ready.
        if (later && moved !== undefined) {
          endMoved(moved.id);
          continue;
        }
        const entry = { order, created: clock().toISOString(), source: 0 };
        // A moved head is cancelled whatever the limits hold. Anything else that a live batch, a
        // claim being released or a limit holds waits for a later pass, before its facts are read.
        if (
          moved === undefined &&
          (orderRefusal(before, order) !== undefined ||
            ordered === free ||
            tally.hold(entry) !== undefined)
        ) {
          continue;
        }
        // A draft, or a push not yet quiet, waits for a later pass, unread.
        if (later && (found.draft !== false || clock().getTime() - pushed < quietMs)) continue;
        // A pass repeats while checks stay red, so they are read before the pull request is.
        if (later && !(await headGreen({ repo, number }, head, signal))) continue;
        let read: PullRequestFacts;
        // A later round starts at the head listed, of a pull request no Brewery batch opened; a
        // bump's round starts when its facts prove it one, which no later round reads.
        let due: boolean;
        try {
          if (later) {
            read = await bumps.reads.pull(repo, number, signal);
            const { branch } = read;
            due =
              read.head === head &&
              openingBatchOf(log.state(), { repo, number, branch }) === undefined;
          } else {
            const bump = await bumps.reads.read(repo, number, signal);
            read = bump;
            due = skipsTasters(bump.facts);
          }
          bumpsUnread.delete(name);
        } catch (error) {
          bumpUnreadOnce(name, `reading the pull request ${name}`, error);
          continue;
        }
        if (read.state !== 'open' || orderedAt(log.state(), repo, number, read.head) || !due) {
          continue;
        }
        // A wind-down that came while the facts were read claims nothing more: its order would be
        // refused after the claim wrote on the code host.
        if (log.state().windDown !== undefined) return ordered;
        if (moved !== undefined) {
          endMoved(moved.id);
          continue;
        }
        const held = await claimHeld(repository, number, clock().toISOString(), signal);
        // The claims of this repository failed: the next pass tries again.
        if (held === 'failed') break;
        if (held !== 'held' || signal.aborted) continue;
        const { head: approved, base, author } = read;
        if (
          orderClaimed(repository, number, { claimedPullRequest: { head: approved, base, author } })
        ) {
          ordered++;
          tally.start(entry);
        }
      }
    }
    return ordered;
  };

  // The issues reported as held or as nobody in users labelled, with the reason: each once, not at
  // every poll.
  const said = new Set<string>();
  const sayOnce = (notice: Extract<IntakeNotice, { kind: 'held' | 'unapproved' }>): void => {
    const key = `${notice.kind}\n${notice.repo}#${notice.issue}\n${notice.reason}`;
    if (said.has(key)) return;
    said.add(key);
    if (notice.kind === 'held') heldNamed.set(key, `${notice.repo}#${notice.issue}`);
    report(notice);
  };
  // The issue each held notice said, by its key in `said`: one that left the queue is reported
  // held again if it is held again.
  const heldNamed = new Map<string, string>();
  const forgetHeldOutside = (queued: readonly { repo: string; issue: number }[]): void => {
    const names = new Set(queued.map(({ repo, issue: number }) => `${repo}#${number}`));
    for (const [key, name] of heldNamed) {
      if (names.has(name)) continue;
      said.delete(key);
      heldNamed.delete(key);
    }
  };

  // The issues whose events a read failed on, until one reads them: each said once.
  const unread = new Set<string>();
  const unreadOnce = (issue: string, error: unknown): void => {
    if (unread.has(issue)) return;
    unread.add(issue);
    report({ kind: 'failed', what: `reading who labelled ${issue}`, error });
  };

  // The issues whose blockers a read failed on, until one reads them: each said once.
  const blockersUnread = new Set<string>();
  /** The blockers of issue `number` of `repo`, or undefined when they cannot be read. */
  const blockersOf = async (
    repo: string,
    number: number,
    signal: AbortSignal,
  ): Promise<readonly Blocker[] | undefined> => {
    const name = `${repo}#${number}`;
    try {
      const blockers = await tracker.blockers(repo, number, signal);
      blockersUnread.delete(name);
      return blockers;
    } catch (error) {
      if (!blockersUnread.has(name)) {
        blockersUnread.add(name);
        report({ kind: 'failed', what: `reading the blockers of ${name}`, error });
      }
      return undefined;
    }
  };

  /**
   * Records each issue a plan waits for that no open sub-order of it, of those `listed`, is blocked
   * by while open any more: its status and its plan comment are written from the ledger alone, and
   * a sub-order may not start for a while after what it waited for closed. Only the sub-orders
   * `known` before `listed` was read count: one decomposed since is missing from `listed` for that
   * reason, not because it closed.
   */
  const recordFreed = async (
    home: string,
    listed: readonly TargetIssue[],
    known: ReadonlySet<number>,
    signal: AbortSignal,
  ): Promise<void> => {
    const open = new Set(
      listed.filter(({ state }) => state === 'open').map(({ number }) => number),
    );
    for (const batch of log.state().batches.values()) {
      const waits = planWaits(log.state(), batch);
      const own = [...log.state().subOrders.values()].filter(
        ({ issue: number, plan }) => plan?.batchId === batch.id && known.has(number),
      );
      // With no sub-order to judge, nothing says the wait ended.
      if (waits.length === 0 || own.length === 0) continue;
      const subOrders = own.filter(({ issue: number }) => open.has(number));
      const links: Blocker[] = [];
      let unread = false;
      for (const { issue: number } of subOrders) {
        const read = await blockersOf(home, number, signal);
        if (read === undefined) unread = true;
        else links.push(...read);
      }
      if (unread) continue;
      for (const blocker of waits) {
        const held = links.some(
          (link) => link.state === 'open' && sameIssue(link, blocker.repo ?? home, blocker.issue),
        );
        if (held) continue;
        const key = effectKey.encode(freedKey(batch.id, blocker));
        issue({ kind: 'record', event: { type: 'effect.applied', key, result: null } });
      }
    }
  };

  // The batches reported as not routable, with the reason: each once, not at every poll.
  const unroutable = new Set<string>();
  const notRouted = (batchId: string, reason: string): void => {
    const key = `${batchId}\n${reason}`;
    if (unroutable.has(key)) return;
    unroutable.add(key);
    report({ kind: 'unrouted', batchId, reason });
  };

  /**
   * Routes every Ordered batch whose Brewery issue `listed` has, by its one `recipe:<name>` label,
   * whoever ordered it, and a claimed batch whose issue has none to the Brewery's default recipe
   * (docs/design/intake/routing.md). `listed`: the Brewery's issues read in this pass.
   */
  const route = async (listed: readonly TargetIssue[], signal: AbortSignal): Promise<void> => {
    for (const batch of log.state().batches.values()) {
      if (batch.lane.kind !== 'ordered') continue;
      const number = breweryIssueOf(log.state(), batch);
      const read = listed.find((each) => each.number === number);
      // A claimed pull request's labels are copied from a pull request someone else opened, so they
      // choose nothing: its batch brews the recipe that reviews it.
      const pullRequest = batch.claimedPullRequest !== undefined;
      const names = pullRequest ? [] : recipeLabels(read?.labels ?? []);
      if (names.length > 1) {
        const all = names.map((name) => `recipe:${name}`).join(' and ');
        notRouted(batch.id, `its issue #${number} carries ${all}; give it one recipe label`);
        continue;
      }
      const [label] = names;
      // No recipe label: a person's Brewery issue waits for its deadline, then a person chooses; a
      // claimed order's read issue goes to the default recipe.
      if (label === undefined && (read === undefined || batch.repo === undefined)) continue;
      const asked = askedOf(log.state(), batch.id, options.breweryRepositories);
      if (label === undefined && !pullRequest) {
        const given = defaultRecipe?.refusal;
        const refusal = typeof given === 'function' ? given(asked) : given;
        if (refusal !== undefined) {
          notRouted(batch.id, refusal);
          continue;
        }
      }
      const fallback = pullRequest ? pullRequestRecipe : defaultRecipe?.name;
      const fallbackReason = pullRequest ? PULL_REQUEST_REASON : DEFAULT_REASON;
      const recipe = label ?? fallback;
      if (recipe === undefined) continue;
      // A claimed batch or a retry, whose recipe the walk could not see: it waits. Where the
      // repository's own files count, they say which version's limit holds, so it is asked at the
      // base once that is read, else before reading it.
      const own = asked.repo !== undefined && limits.counts?.(asked.repo) === true;
      const heldAt = (at: Asked): boolean => {
        const hold = routeHold(log.state(), recipe, limits, at);
        if (hold !== undefined) notRouted(batch.id, holdText(hold));
        return hold !== undefined;
      };
      if (!own && heldAt(asked)) continue;
      // The base its change starts at, read as late as it can be.
      let base: string | undefined;
      if (asked.repo !== undefined && baseOf !== undefined) {
        try {
          base = await baseOf(asked.repo, signal);
        } catch (error) {
          report({ kind: 'failed', what: `reading the base of ${asked.repo}`, error });
          continue;
        }
        // As before the first read: neither a pass given up nor a wind-down routes anything.
        if (signal.aborted || log.state().windDown !== undefined) return;
      }
      if (own) {
        // The limit is of the version the route would run, the engineer's answer included.
        const at = askedOf(log.state(), batch.id, options.breweryRepositories, base);
        const replaced = options.recipes && replacementFor(log.state(), options.recipes, at);
        if (heldAt(withReplaced(at, replaced))) continue;
      }
      const command = {
        kind: 'route',
        batchId: batch.id,
        recipe,
        reason: label === undefined ? fallbackReason : `the label recipe:${label}`,
        source: label === undefined ? 'router' : 'label',
        ...(base === undefined ? {} : { base }),
      } as const;
      const decision = log.issue(command, clock());
      if (decision.kind !== 'accepted') notRouted(batch.id, decision.reason);
      // A route that asked about the broken files of its repository chose no recipe.
      else if (decision.events.some(({ type }) => type === 'batch.recipe_chosen')) {
        report({ kind: 'routed', batchId: batch.id, recipe });
      }
    }
  };

  /** Whether an Ordered batch waits for the Brewery's issues to be routed by. */
  const awaitsRouting = (): boolean => {
    const state = log.state();
    return [...state.batches.values()].some(
      (batch) => batch.lane.kind === 'ordered' && breweryIssueOf(state, batch) !== undefined,
    );
  };

  const work = async (signal: AbortSignal): Promise<void> => {
    await recordEnds(signal);
    const failed = (what: string, error: unknown): void => report({ kind: 'failed', what, error });
    if (!signal.aborted) await recordAwaited({ log, tracker, clock, failed }, signal);
    const passBases = readingTipsOnce(bases);
    if (checks !== undefined && !signal.aborted) {
      await recordChecks(
        {
          log,
          reader: checks,
          clock,
          failed,
          ...(checkTestStep === undefined ? {} : { testStep: checkTestStep }),
          followsHandPushes: options.followsHandPushes === true,
          waitsForVerdict: awaitsVerdict,
          waitDraftOwed,
          mergeHandHead: (of) =>
            checkHandHead({ log, repositories: passBases, clock, failed }, of, signal),
        },
        signal,
      );
    }
    if (reviews !== undefined && !signal.aborted) {
      const who = { users: authors, self: claimant.login };
      await recordReviews({ log, reader: reviews, clock, failed, ...who }, signal);
    }
    if (misses !== undefined && !signal.aborted) {
      const read = { log, ...misses, users: authors, cursors, clock, failed };
      await recordMisses(read, signal);
    }
    // Before routing, so an order an answer sends back is routed in this pass.
    if (brewery !== undefined && replies !== undefined && !signal.aborted) {
      const pass = { log, replies, brewery, users: authors, clock, failed, refused: notRouted };
      await recordReplies(pass, signal);
    }
    // After the checks and reviews, which say whether a brief is still current.
    if (drafts !== undefined && !signal.aborted) {
      const { recipes, breweryRepositories: repositories } = options;
      await recordDraftHolds({ log, drafts, recipes, repositories, clock, failed }, signal);
    }
    if (bases.length > 0 && !signal.aborted) {
      await checkBases({ log, repositories: passBases, clock, failed }, signal);
      // Each pair of open heads of one repository once, after their base checks.
      if (!signal.aborted) await checkPairs({ log, repositories: bases, clock, failed }, signal);
    }
    // Before the queue, so a release recorded here starts its sub-order in this pass.
    if (releases !== undefined && !signal.aborted) {
      const released = (repo: string, version: string): void =>
        report({ kind: 'released', repo, version });
      await recordReleases({ log, reader: releases, clock, released, failed }, signal);
    }
    // pause --all holds the intake: it orders and claims nothing, and still routes. A wind-down
    // holds routing too, and with it the sub-order a release freed.
    const winding = log.state().windDown !== undefined;
    const free =
      log.state().pauses.all === undefined && !winding ? freeCapacity(log.state(), capacity) : 0;
    // The Brewery's issues read in this pass, for routing and for what plans wait for: target
    // issues never route.
    let listed: readonly TargetIssue[] = [];
    let breweryRead = true;
    const known = new Set(log.state().subOrders.keys());
    const planWaiting = [...log.state().batches.values()].some(
      (batch) => planWaits(log.state(), batch).length > 0,
    );
    if (brewery !== undefined && (free > 0 || awaitsRouting() || planWaiting)) {
      try {
        listed = await tracker.issues(brewery, undefined, signal);
      } catch (error) {
        breweryRead = false;
        report({ kind: 'failed', what: `listing ${brewery}`, error });
      }
    }
    if (brewery !== undefined && planWaiting && breweryRead) {
      await recordFreed(brewery, listed, known, signal);
    }
    const ordered =
      free > 0 && !signal.aborted ? await orderQueue(listed, free, signal, breweryRead) : 0;
    // What this pass ordered shows its Ordered lane before it is routed.
    if (options.ordered !== undefined && !signal.aborted && ordered > 0 && awaitsRouting()) {
      await options.ordered();
    }
    // A pass given up at its deadline routes nothing, nor one a wind-down came to while it waited
    // for the tick.
    if (!signal.aborted && log.state().windDown === undefined) await route(listed, signal);
  };

  /** Runs one pass until `deadlineMs`, then aborts its signal, reports it and settles. */
  const pass = async (): Promise<void> => {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        const error = new Error(
          `The intake pass took longer than its deadline of ${deadlineMs} ms`,
        );
        controller.abort(error);
        report({ kind: 'failed', what: 'the pass', error });
        resolve();
      }, deadlineMs);
    });
    const working = work(controller.signal);
    // What it does after the deadline is no longer awaited: never an unhandled rejection.
    working.catch(() => {});
    try {
      await Promise.race([working, late]);
    } finally {
      clearTimeout(timer);
    }
  };

  // One pass at a time, whoever calls: two would both find a claim of the first as their own and
  // order the issue twice.
  let passing: Promise<unknown> = Promise.resolve();
  return {
    poll: () => {
      const next = passing.then(pass);
      passing = next.catch(() => {});
      return next;
    },
  };
};
