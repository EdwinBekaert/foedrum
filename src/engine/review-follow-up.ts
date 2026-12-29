// What a follow-up review starts from: the finished reviews of a pull request, and the problems
// they recorded that none answered as solved. Pure.

import type { ReviewDone } from '../schemas/review.ts';
import type { Batch, HeadReview } from './fold.ts';

/** The reviews of `url` that ended with a record, oldest first. */
export const finishedReviews = (
  { headReviews }: Pick<Batch, 'headReviews'>,
  url: string,
): (HeadReview & { end: ReviewDone })[] =>
  (headReviews ?? []).flatMap((review) =>
    review.pullRequest === url && review.end?.kind === 'done'
      ? [{ ...review, end: review.end }]
      : [],
  );

export const unsolvedProblems = (batch: Batch, url: string): ReviewDone['problems'] => {
  const done = finishedReviews(batch, url);
  const solved = new Set(
    done.flatMap(({ end }) =>
      (end.answers ?? []).flatMap(({ number, answer }) => (answer === 'solved' ? [number] : [])),
    ),
  );
  return done.flatMap(({ end }) => end.problems.filter(({ number }) => !solved.has(number)));
};
