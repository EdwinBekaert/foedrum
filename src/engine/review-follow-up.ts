// What a follow-up review starts from: the finished reviews of a pull request, and the problems
// they recorded that none answered as solved. Pure.

import type { ReviewDone } from '../schemas/review.ts';
import type { Batch, HeadReview, ProblemOutcome } from './fold.ts';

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

/** Every problem the finished reviews of `url` recorded. */
export const recordedProblems = (
  batch: Pick<Batch, 'headReviews'>,
  url: string,
): ReviewDone['problems'] => finishedReviews(batch, url).flatMap(({ end }) => end.problems);

/** Why `numbers` are refused when no review of the pull request `named` recorded them. */
export const notRecorded = (named: string, numbers: string): string =>
  `no review of ${named} recorded a problem ${numbers}`;

/** The outcome that holds for the problem `number` of `url`: the latest one said. */
export const outcomeOf = (
  { outcomes }: Pick<Batch, 'outcomes'>,
  url: string,
  number: number,
): ProblemOutcome | undefined =>
  outcomes?.findLast((each) => each.pullRequest === url && each.number === number);

/** The problems the reviews of `url` recorded that none answered as solved. */
const notSolved = (batch: Batch, url: string): ReviewDone['problems'] => {
  const done = finishedReviews(batch, url);
  const solved = new Set(
    done.flatMap(({ end }) =>
      (end.answers ?? []).flatMap(({ number, answer }) => (answer === 'solved' ? [number] : [])),
    ),
  );
  return done.flatMap(({ end }) => end.problems.filter(({ number }) => !solved.has(number)));
};

/** Those a follow-up is asked about: one that was left is open no more. */
export const unsolvedProblems = (batch: Batch, url: string): ReviewDone['problems'] =>
  notSolved(batch, url).filter(({ number }) => outcomeOf(batch, url, number)?.outcome !== 'leave');

/** Every problem of the reviews of `url` that was left, with the reason given. */
export const leftProblems = (batch: Batch, url: string) =>
  recordedProblems(batch, url).flatMap((problem) => {
    const said = outcomeOf(batch, url, problem.number);
    // `point` records no problem as left without its reason.
    return said?.outcome === 'leave' ? [{ ...problem, why: said.why as string }] : [];
  });

/** The problems nobody gave an outcome, those a later review answered as solved apart. */
export const undecidedProblems = (batch: Batch, url: string): ReviewDone['problems'] =>
  notSolved(batch, url).filter(({ number }) => outcomeOf(batch, url, number) === undefined);
