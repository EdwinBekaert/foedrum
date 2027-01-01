// serve's reviews: each one a person or the Barkeeper asked for runs once, beside the ticks, and
// its record is appended when it ends. A review takes no brewing slot; a limit of their own holds.

import type { ReviewPromptInput } from '../brewers/review-session.ts';
import { messageOf } from '../platform/errors.ts';
import { pullRequestOf } from '../schemas/events.ts';
import type { ReviewEnd, ReviewRan } from '../schemas/review.ts';
import type { RecordedEvent } from './decide.ts';
import type { Batch, HeadReview, State } from './fold.ts';
import { knownCommits } from './pull-request.ts';
import { leftProblems, unsolvedProblems } from './review-follow-up.ts';
import { keptText, reviewEnd } from './review-record.ts';
import type { ReviewRules, ReviewSession, ReviewSettings } from './review-session.ts';

const STOPPED = 'serve stopped while it ran';
const ENDED = 'the pull request was merged or closed before it ran';

export type ReviewRunEvent = Extract<
  RecordedEvent,
  { type: 'pull_request.review_started' | 'pull_request.review_ended' }
>;

export interface ReviewRunsOptions {
  state: () => State;
  record: (event: ReviewRunEvent) => Promise<unknown>;
  clock: () => Date;
  session: ReviewSession;
  /** The texts a review of the pull request `url` of `batch` reads. */
  inputs: (batch: Batch, url: string, signal: AbortSignal) => Promise<ReviewPromptInput>;
  /** The house-yeast rules of `repo` as they are now, read as a review of it starts. */
  rules?: (repo: string) => ReviewRules;
  /** The settings as they are now, read as a review starts. */
  settings?: () => ReviewSettings;
  /** How many may run at once, read at each poll. */
  limit: () => number;
  /** Stops the reviews that run. */
  signal: AbortSignal;
  /** Told when a review's start or end could not be recorded; it is not started again by itself. */
  failed?: (what: string, error: unknown) => void;
}

export const createReviewRuns = ({
  state,
  record,
  clock,
  session,
  inputs,
  rules,
  settings,
  limit,
  signal,
  failed,
}: ReviewRunsOptions) => {
  const running = new Map<string, Promise<unknown>>();
  const ended = (batchId: string, review: number, end: ReviewEnd) =>
    record({
      type: 'pull_request.review_ended',
      batchId,
      review,
      end,
      at: clock().toISOString(),
    });

  const run = async (batch: Batch, review: number, asked: HeadReview): Promise<void> => {
    const { pullRequest, head, files, since, effort } = asked;
    const isCommit = (word: string): boolean =>
      word === head || knownCommits(state(), batch.id)(word);
    const at = clock().toISOString();
    await record({ type: 'pull_request.review_started', batchId: batch.id, review, at });
    let end: ReviewEnd;
    try {
      const followUp =
        since === undefined ? undefined : { since, problems: unsolvedProblems(batch, pullRequest) };
      const left = leftProblems(batch, pullRequest);
      let ran: ReviewRan | undefined;
      const request = {
        ...(effort === undefined ? {} : { effort }),
        chose: (chosen: ReviewRan) => {
          ran = chosen;
        },
        ...(left.length === 0 ? {} : { left }),
        inputs: await inputs(batch, pullRequest, signal),
        batchId: batch.id,
        pullRequest,
        head,
        ...(files === undefined ? {} : { files }),
        ...(followUp === undefined ? {} : { followUp }),
        ...(rules === undefined ? {} : { rules: rules(pullRequestOf(pullRequest).repo) }),
        ...(settings === undefined ? {} : { settings: settings() }),
      };
      const result = await session(request, signal);
      signal.throwIfAborted();
      end = reviewEnd(
        result,
        files,
        isCommit,
        followUp?.problems.map(({ number }) => number),
        ran,
      );
    } catch (error) {
      const reason = signal.aborted ? STOPPED : keptText(messageOf(error), isCommit);
      end = { kind: 'failed', reason };
    }
    await ended(batch.id, review, end);
  };

  return {
    /** Starts what was asked for, as far as the limit goes; never waits for a review. */
    poll(): void {
      const { batches, windDown } = state();
      for (const batch of batches.values()) {
        for (const [index, asked] of (batch.headReviews ?? []).entries()) {
          const review = index + 1;
          const key = `${batch.id}.${review}`;
          if (asked.end !== undefined || running.has(key)) continue;
          // Started by a serve that ended without saying how: never started again by itself.
          const lost = asked.started === true ? STOPPED : undefined;
          const why = batch.pullRequestEnds?.[asked.pullRequest] === undefined ? lost : ENDED;
          if (why === undefined && (windDown !== undefined || running.size >= limit())) continue;
          const work =
            why === undefined
              ? run(batch, review, asked)
              : ended(batch.id, review, { kind: 'failed', reason: why });
          running.set(
            key,
            work
              .catch((error: unknown) =>
                failed?.(`recording review ${review} of ${batch.id}`, error),
              )
              .finally(() => running.delete(key)),
          );
        }
      }
    },
    /** How many reviews run now. */
    sessions: (): number => running.size,
    /** Once every review that runs has recorded its end. */
    settled: (): Promise<unknown> => Promise.all(running.values()),
  };
};
