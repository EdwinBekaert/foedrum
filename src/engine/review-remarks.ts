// The remarks of the reviews that sent a batch back (ADR 0432): each review's body and each line
// comment is a finding its round's brewer gives a disposition, at the remark's place. The route
// input asks for them, the runner settles a done with no commit by them, the next round's Tasters
// read them, and Foedrum replies on the pull request with them. Pure: read from the folded batch.

import type { AskedReview, ScheduleRoute } from '../schemas/events.ts';
import { type Disposition, dispositionsOf } from '../schemas/out-doc.ts';
import { type Batch, joinedAfter, joinedUpTo, roundRouteOf } from './fold.ts';
import { withDispositions } from './lens-rounds.ts';

/** One remark of a review: its body, with no file, or a comment at its file and line. */
export interface Remark {
  review: number;
  by: string;
  file?: string;
  line?: number;
  text: string;
}

/** Each remark of `reviews`: a review's body when it has one, then its comments in order. */
export const remarksOf = (reviews: readonly AskedReview[]): Remark[] =>
  reviews.flatMap(({ id, by, body, comments }) => [
    ...(body.trim() === '' ? [] : [{ review: id, by, text: body }]),
    ...comments.map(({ path, line, body: text }) => ({
      review: id,
      by,
      file: path,
      ...(line === undefined ? {} : { line }),
      text,
    })),
  ]);

/**
 * The reviews a pull request route names, then the `joined` ones its round's attempts took on (ADR
 * 0534), as recorded, and the ids none records.
 */
export const reviewsOfRoute = (
  batch: Batch,
  route: Extract<ScheduleRoute, { why: 'pull_request' }>,
  joined: readonly number[] = [],
): { reviews: AskedReview[]; unrecorded: number[] } => {
  const kept = batch.reviewsKept?.[route.pullRequest] ?? [];
  const named = [...(route.reviews ?? []), ...joined].map((id) => ({
    id,
    found: kept.find((each) => each.id === id),
  }));
  return {
    reviews: named.flatMap(({ found }) => found ?? []),
    unrecorded: named.filter(({ found }) => found === undefined).map(({ id }) => id),
  };
};

/** A review round a brewer answered: its attempt, where it ran on the path, and each remark's answer. */
export interface ReviewAnswer {
  stepId: string;
  attempt: number;
  at: number;
  pullRequest: string;
  reviews: readonly AskedReview[];
  remarks: readonly { remark: Remark; disposition?: Disposition }[];
}

/**
 * The dispositions at a file that the findings rounds of the path `after` a review round gave, up to
 * the next round sent back from the pull request, the newest round first so the last answer to a
 * remark is the one found first: a Taster's finding contested a disposition, and the round that
 * answered it again changed it (ADR 0508). A disposition with no file is the change as a whole's,
 * never a remark's, except in a round that took reviews on (ADR 0534): its last no-file dispositions,
 * as many as the bodies of those reviews, are their answers, in order, returned by the review's id.
 */
const laterDispositions = (
  batch: Batch,
  after: NonNullable<Batch['path']>,
  pullRequest: string,
): { later: Disposition[]; bodies: Map<number, Disposition> } => {
  const later: Disposition[] = [];
  const bodies = new Map<number, Disposition>();
  const kept = batch.reviewsKept?.[pullRequest] ?? [];
  for (const { stepId, attempt } of after) {
    const step = batch.steps.get(stepId);
    const ran = step?.attempts.get(attempt);
    const route = step === undefined ? undefined : roundRouteOf(step, attempt);
    if (route?.why === 'pull_request') break;
    if (
      step !== undefined &&
      route?.why === 'findings' &&
      ran?.phase === 'finished' &&
      ran.outcome.kind === 'succeeded'
    ) {
      const given = dispositionsOf(ran.outcome.output);
      later.unshift(...given.filter(({ file }) => file !== undefined));
      const taken = joinedUpTo(step, attempt).flatMap(
        (id) => kept.find((each) => each.id === id) ?? [],
      );
      const asked = remarksOf(taken).filter(({ file }) => file === undefined);
      // The round's findings list its own and its group's first, the bodies it took on last, so the
      // last no-file answers are the bodies'.
      const wholes = given.filter(({ file }) => file === undefined).slice(-asked.length);
      for (const { finding, disposition } of withDispositions(asked, wholes)) {
        if (disposition !== undefined) bodies.set(finding.review, disposition);
      }
    }
  }
  return { later, bodies };
};

/**
 * The review rounds of `batch` whose brewer succeeded, in the order they started, and the rounds for
 * failing checks that took reviews on (ADR 1485): each remark with its last disposition of the run,
 * from a later findings round when it answered the remark again, else the first at its place not
 * already taken, or none, which reads as open (ADR 0508).
 */
export const reviewAnswers = (batch: Batch): ReviewAnswer[] => {
  const path = batch.path ?? [];
  return path.flatMap(({ stepId, attempt }, at) => {
    const step = batch.steps.get(stepId);
    const ran = step?.attempts.get(attempt);
    if (step === undefined || ran?.phase !== 'finished' || ran.outcome.kind !== 'succeeded') {
      return [];
    }
    const route = roundRouteOf(step, attempt);
    if (route?.why !== 'pull_request') return [];
    if (route.cause !== 'review' && route.cause !== undefined) return [];
    // The reviews its retries and answers took on, and those the findings rounds after it did.
    const took = joinedUpTo(step, attempt);
    // A round for failing checks answers the reviews it took on, if any, apart from its check.
    if (route.cause === undefined && took.length === 0) return [];
    const { reviews } = reviewsOfRoute(batch, route, [...took, ...joinedAfter(batch, at)]);
    const found = remarksOf(reviews);
    const given = dispositionsOf(ran.outcome.output);
    // The first no-file disposition of such a round answers its check, the first finding it asked
    // for; a review's body has one only after it (ADR 1485, amending ADR 0534).
    const check =
      route.cause === undefined ? given.findIndex(({ file }) => file === undefined) : -1;
    const first = withDispositions(
      found,
      given.filter((_, number) => number !== check),
    );
    const { later, bodies } = laterDispositions(batch, path.slice(at + 1), route.pullRequest);
    const last = withDispositions(found, later);
    const remarks = first.map(({ finding, disposition }, number) => {
      const body = finding.file === undefined ? bodies.get(finding.review) : undefined;
      const answered = last[number]?.disposition ?? body ?? disposition;
      return { remark: finding, ...(answered === undefined ? {} : { disposition: answered }) };
    });
    return [{ stepId, attempt, at, pullRequest: route.pullRequest, reviews, remarks }];
  });
};
