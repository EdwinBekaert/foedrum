// The reviews of an open pull request that send its batch back: each intake pass reads the reviews
// of the pull request a batch on tap follows, or brews a round for, and records those of someone in
// the Brewery's `users`, its own login included, that were submitted with "Comment" or ask for
// changes, and have not sent the batch back yet (docs/design/intake/open-pull-requests.md). A
// pending review, which holds the person's line comments until they submit it, a review by
// anyone else, and a reply in a review thread (a review of its own on GitHub, with no body and
// only replies) are never recorded. A pull request someone else pushed to is read while a recorded
// review of it waits, so that one dismissed since is cleared; none of its reviews sends the batch
// back.

import { type AskedReview, MOST_REVIEWS, type ReviewComment } from '../schemas/events.ts';
import type { CommandLog } from './command-log.ts';
import { actedOn, type Batch, foldedBatch, type State } from './fold.ts';
import { same } from './issue-claims.ts';
import { brewingOf, openOf, someoneElsePushed, unendedPullRequestOf } from './pull-request.ts';

/**
 * A review of a pull request as the code host has it now: its id, its author's login (none for a
 * deleted account), its state as GitHub names it, the commit it reviewed and its body, read for
 * secrets and cut as a record keeps it.
 */
export interface ReadReview {
  id: number;
  by?: string;
  state: string;
  commit?: string;
  body: string;
}

/** What the pass reads of an open pull request's reviews; GitHub's is `githubReviewReader`. */
export interface PullRequestReviewReader {
  /** Every review of the pull request at `url`, oldest first, page after page. */
  reviews(url: string, signal?: AbortSignal): Promise<readonly ReadReview[]>;
  /**
   * The new line comments of review `review`, as many as a record keeps, and how many more. A
   * reply in an existing thread is none of them: `replies` counts them, when there are any.
   */
  comments(
    url: string,
    review: number,
    signal?: AbortSignal,
  ): Promise<{ comments: readonly ReviewComment[]; more?: number; replies?: number }>;
}

export interface ReviewReadOptions {
  log: CommandLog;
  reader: PullRequestReviewReader;
  clock: () => Date;
  /** The Brewery's `users`: only their reviews count. */
  users: readonly string[];
  /** The Brewery's own login, whose review counts as any login's in `users` does. */
  self: string;
  /** What it could not do: reviews it could not read, a refused record. */
  failed: (what: string, error: unknown) => void;
}

// The states that change where a person stands on GitHub; a comment or a pending review does not.
const STANDING = new Set(['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']);

/**
 * The reviews of `reviews` that send the batch back, oldest first: of each person in `users`,
 * compared ignoring case, every review submitted with "Comment", and their latest review that
 * approves, asks for changes or was dismissed, when it asks for changes, as GitHub tells where a
 * reviewer stands. Submitting is the person's "done": a pending review is none of them.
 */
export const askingReviews = (
  reviews: readonly ReadReview[],
  users: readonly string[],
): ReadReview[] => {
  const latest = new Map<string, ReadReview>();
  const commented: ReadReview[] = [];
  for (const review of [...reviews].sort((a, b) => a.id - b.id)) {
    const { by } = review;
    if (by === undefined || !users.some((user) => same(user, by))) continue;
    if (review.state === 'COMMENTED') commented.push(review);
    else if (STANDING.has(review.state)) latest.set(by.toLowerCase(), review);
  }
  return [
    ...commented,
    ...[...latest.values()].filter(({ state }) => state === 'CHANGES_REQUESTED'),
  ].sort((a, b) => a.id - b.id);
};

/**
 * The recorded reviews of the open pull request `url` of `batch` that ask for changes and have
 * not sent it back, and how many more the record left out.
 */
export const askedOf = (
  batch: Batch,
  url: string,
): { reviews: readonly AskedReview[]; more: number } => {
  const record = batch.pullRequestReviews?.[url];
  const acted = actedOn(batch, url);
  return {
    reviews: (record?.reviews ?? []).filter(({ id }) => !acted.has(id)),
    more: record?.more ?? 0,
  };
};

/** The notes `foedrum send-back` typed among those: only they have a `via`. */
export const waitingNotes = (batch: Batch, url: string): AskedReview[] =>
  askedOf(batch, url).reviews.filter(({ via }) => via !== undefined);

/**
 * The record of the reviews `all` of a pull request, as many as one keeps, and how many more:
 * those it cuts and the `over` not in `all`.
 */
export const reviewsRecord = (
  batchId: string,
  pullRequest: string,
  all: readonly AskedReview[],
  over: number,
) => {
  const reviews = all.slice(0, MOST_REVIEWS);
  const more = over + all.length - reviews.length;
  return {
    type: 'pull_request.reviews_read',
    batchId,
    pullRequest,
    reviews,
    ...(more > 0 ? { more } : {}),
  } as const;
};

/**
 * Whether `reviews` and `more` say nothing new against `latest`, the batch's latest record of a
 * pull request's reviews that ask for changes: with no record, when they name none.
 */
export const sameReviews = (
  latest: { reviews: readonly { id: number }[]; more?: number } | undefined,
  reviews: readonly { id: number }[],
  more: number,
): boolean => {
  const idsOf = (list: readonly { id: number }[]): string => list.map(({ id }) => id).join(',');
  return latest === undefined
    ? reviews.length === 0
    : idsOf(latest.reviews) === idsOf(reviews) && (latest.more ?? 0) === more;
};

/** The pull request of `batch` someone else pushed to, while a recorded review of it waits. */
const pushedOverReviewed = (state: State, batch: Batch): string | undefined => {
  const url = unendedPullRequestOf(state, batch);
  if (url === undefined || !someoneElsePushed(state, batch, url)) return undefined;
  return askedOf(batch, url).reviews.some(({ via }) => via === undefined) ? url : undefined;
};

/**
 * One pass: reads the reviews of the open pull request of every batch on tap that follows one, or
 * brewing a round for one, and records those that ask for changes when they changed,
 * with the comments of each review it did not record before. It reads one someone else pushed to
 * as well, while a recorded review of it waits.
 */
export const recordReviews = async (
  options: ReviewReadOptions,
  signal: AbortSignal,
): Promise<void> => {
  const { log, reader, clock, users, failed } = options;
  for (const batchId of [...log.state().batches.keys()]) {
    if (signal.aborted) return;
    // Each batch as the log has it now: other writers append beside the pass.
    const state = log.state();
    const batch = state.batches.get(batchId);
    if (batch === undefined) continue;
    const url =
      (openOf(state, batch) ?? brewingOf(state, batch))?.url ?? pushedOverReviewed(state, batch);
    if (url === undefined) continue;
    let read: readonly ReadReview[];
    try {
      read = await reader.reviews(url, signal);
    } catch (error) {
      failed(`reading the reviews of ${url}`, error);
      continue;
    }
    if (signal.aborted) return;
    const acted = actedOn(batch, url);
    const asking = askingReviews(read, users).filter(({ id }) => !acted.has(id));
    const latest = batch.pullRequestReviews?.[url];
    // A review keeps the text it was recorded with: its comments are read once.
    const known = new Map((latest?.reviews ?? []).map((review) => [review.id, review]));
    // A send-back's note is no review GitHub lists: it stays until a round took it on.
    const room = MOST_REVIEWS - waitingNotes(batch, url).length;
    const listed: AskedReview[] = [];
    let over = 0;
    try {
      for (const { id, by = '', commit, body } of asking) {
        if (listed.length >= room) {
          over += 1;
          continue;
        }
        const kept = known.get(id);
        if (kept !== undefined) {
          listed.push(kept);
          continue;
        }
        const { comments, more: left, replies } = await reader.comments(url, id, signal);
        // A reply in a review thread is a review of its own on GitHub: no words, nothing to answer.
        if (body.trim() === '' && comments.length === 0 && replies !== undefined) continue;
        listed.push({
          id,
          by,
          ...(commit === undefined ? {} : { commit }),
          body,
          comments: [...comments],
          ...(left === undefined || left === 0 ? {} : { more: left }),
        });
      }
    } catch (error) {
      failed(`reading the review comments of ${url}`, error);
      continue;
    }
    if (signal.aborted) return;
    /** The record of what was listed, behind the notes that wait on `of`. */
    const recordOn = (of: Batch) =>
      reviewsRecord(batchId, url, [...waitingNotes(of, url), ...listed], over);
    const seen = recordOn(batch);
    if (sameReviews(latest, seen.reviews, seen.more ?? 0)) continue;
    // A note can be sent while GitHub is read: the waiting ones are read where the record is written.
    const decision = log.issue(
      () => ({ kind: 'record', event: recordOn(foldedBatch(log.state(), batchId)) }),
      clock(),
    );
    if (decision.kind === 'refused') {
      failed(`recording the reviews of ${url}`, new Error(decision.reason));
    }
  }
};
