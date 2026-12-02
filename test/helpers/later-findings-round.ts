// The events of a review round whose dismissal a Taster contested, so a later round of the same
// step went back along the findings route before the round's push (#1323, ADR 0432): what the
// reply on the pull request and the next Taster read the last disposition of each remark from.

import type { Event } from '../../src/schemas/events.ts';
import { answeredRound, doneWith, reviewRoute, reviewsRead } from './answered-round.ts';
import { openedOnTap, secondHead } from './open-pull-request.ts';

const at = '2026-10-15T12:00:00.000Z';
const deadlineAt = '2026-10-15T13:00:00.000Z';

/**
 * Review 81 sent the batch back: attempt 2 of `plan` answered it with `first`, a Taster sent it back
 * along the findings route, attempt 3 answered with `later`, and the round's action pushed.
 */
export const reviewThenFindingsRound = (
  first: readonly unknown[],
  later: readonly unknown[],
): Event[] => [
  ...openedOnTap(),
  reviewsRead(),
  {
    type: 'step.scheduled',
    batchId: 'b1',
    stepId: 'plan',
    attempt: 2,
    deadlineAt,
    route: reviewRoute([81]),
  },
  { type: 'step.started', at, batchId: 'b1', stepId: 'plan', attempt: 2 },
  {
    type: 'step.finished',
    at,
    batchId: 'b1',
    stepId: 'plan',
    attempt: 2,
    outcome: { kind: 'succeeded', output: doneWith(first) as null },
  },
  ...answeredRound({ from: 'taste', why: 'findings' }, doneWith(later), secondHead, 3),
];
