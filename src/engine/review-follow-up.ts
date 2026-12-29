// What a follow-up review starts from: the last finished review of a pull request, and the problems
// its reviews recorded that none answered as solved. Pure.

import type { ReviewDone } from '../schemas/review.ts';
import type { Batch, HeadReview } from './fold.ts';

const doneOf = (batch: Batch, url: string): (HeadReview & { end: ReviewDone })[] =>
  (batch.headReviews ?? []).flatMap((review) =>
    review.pullRequest === url && review.end?.kind === 'done'
      ? [{ ...review, end: review.end }]
      : [],
  );

export const lastFinishedReview = (batch: Batch, url: string): HeadReview | undefined =>
  doneOf(batch, url).at(-1);

export const unsolvedProblems = (batch: Batch, url: string): ReviewDone['problems'] => {
  const done = doneOf(batch, url);
  const solved = new Set(
    done.flatMap(({ end }) =>
      (end.answers ?? []).flatMap(({ number, answer }) => (answer === 'solved' ? [number] : [])),
    ),
  );
  return done.flatMap(({ end }) => end.problems.filter(({ number }) => !solved.has(number)));
};
