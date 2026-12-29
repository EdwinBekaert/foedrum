// The state and the runs of the reviews serve starts, for the tests that drive `createReviewRuns`
// without a Brewery: one batch with one review asked for. No process starts.

import type { State } from '../../src/engine/fold.ts';
import { createReviewRuns, type ReviewRunsOptions } from '../../src/engine/review-runs.ts';
import { reviewDone } from './review-verdict.ts';

export const REVIEWED_PULL_REQUEST = 'https://github.com/acme/web/pull/1';

/** The state of batch `12-1`, which has asked for a review of the pull request's head `head`. */
export const stateAskingReview = (head: string): State =>
  ({
    batches: new Map([
      ['12-1', { id: '12-1', headReviews: [{ pullRequest: REVIEWED_PULL_REQUEST, head }] }],
    ]),
    effects: new Map(),
  }) as unknown as State;

/** The runs over `state`, with a session that ends whole and the options `fields` change. */
export const reviewRunsOver = (state: State, fields: Partial<ReviewRunsOptions> = {}) =>
  createReviewRuns({
    state: () => state,
    record: async () => undefined,
    clock: () => new Date(0),
    session: async () => reviewDone(),
    inputs: async () => ({
      issue: 'an issue',
      pullRequest: 'a text',
      comments: [],
      brief: 'brief',
    }),
    limit: () => 2,
    signal: new AbortController().signal,
    ...fields,
  });
