// Events of a batch on tap that went back from its open pull request for one round and was
// answered by the brewer: the round's route, the out doc its goto step wrote, and the batch On tap
// again with the round's push. What a review round's and a failing-check round's dispositions are
// read from.

import type { AskedReview, Event, ScheduleRoute } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';
import {
  baseTip,
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
  pushed,
} from './open-pull-request.ts';

const deadlineAt = '2026-10-15T13:00:00.000Z';

/** The review `askedReview` is a record of: one body and two comments, one with no line. */
export const reviewBody = 'Name the flag.';
export const lineComment = { id: 501, path: 'src/cli.ts', line: 12, body: 'Call it --json.' };
export const fileComment = { id: 502, path: 'src/old.ts', body: 'Remove this file.' };
export const askedReview: AskedReview = {
  id: 81,
  by: 'ada',
  commit: firstHead,
  body: reviewBody,
  comments: [lineComment, fileComment],
};

/** The record of `reviews`, as a pass writes it for the pull request. */
export const reviewsRead = (reviews: readonly AskedReview[] = [askedReview]): Event =>
  eventBuilders['pull_request.reviews_read']({
    pullRequest: fixPullRequest,
    reviews: [...reviews],
  });

/** The route of a round sent back for the reviews `ids`, from the head `head`. */
export const reviewRoute = (ids: number[], head = firstHead): ScheduleRoute => ({
  from: OPEN,
  why: 'pull_request',
  pullRequest: fixPullRequest,
  head,
  cause: 'review',
  reviews: ids,
});

/** The route of a round sent back for the failing checks of `head`. */
export const checksRoute = (head = firstHead): ScheduleRoute => ({
  from: OPEN,
  why: 'pull_request',
  pullRequest: fixPullRequest,
  head,
});

/** The route of a round sent back for a failing check of the merged tree of `head` with the base at `tip`. */
export const mergedCheckRoute = (head = firstHead, tip = baseTip): ScheduleRoute => ({
  from: OPEN,
  why: 'pull_request',
  pullRequest: fixPullRequest,
  head,
  cause: 'merged_check',
  tip,
});

/** A brewer's out doc: done, with `dispositions`. */
export const doneWith = (dispositions: readonly unknown[]): unknown => ({
  status: 'done',
  summary: 'Judged what the round brought back',
  assumptions: [],
  dispositions,
});

/**
 * Attempt `attempt` of `plan` along `route`, finished with `output`, then the action again, which
 * pushes `head`, and the batch On tap. With `finish` false the round stops before its action ends,
 * and the batch is brewing.
 */
export const answeredRound = (
  route: ScheduleRoute,
  output: unknown,
  head = firstHead,
  attempt = 2,
  finish = true,
): Event[] => {
  const plan: Event[] = [
    eventBuilders['step.scheduled']({ stepId: 'plan', attempt, deadlineAt, route }),
    eventBuilders['step.started']({ stepId: 'plan', attempt }),
    eventBuilders['step.finished']({
      stepId: 'plan',
      attempt,
      outcome: { kind: 'succeeded', output: output as null },
    }),
    eventBuilders['step.scheduled']({ stepId: OPEN, attempt, deadlineAt }),
    eventBuilders['step.started']({ stepId: OPEN, attempt }),
  ];
  if (!finish) return plan;
  return [
    ...plan,
    pushed('b1', head, attempt),
    eventBuilders['step.finished']({
      stepId: OPEN,
      attempt,
      outcome: { kind: 'succeeded', output: { pullRequest: fixPullRequest } as unknown as null },
    }),
    eventBuilders['batch.on_tap']({ pullRequests: [fixPullRequest] }),
  ];
};

/**
 * The batch whose review 81 sent it back, its brewer answering with `dispositions`; the round runs
 * on when `finish` is false.
 */
export const reviewRoundEvents = (dispositions: readonly unknown[], finish = true): Event[] => [
  ...openedOnTap(),
  reviewsRead(),
  ...answeredRound(reviewRoute([81]), doneWith(dispositions), firstHead, 2, finish),
];
