// What a review round keeps of its reviews once a later pass records none, or others (ADR 0432):
// the route input, the reply and the Tasters' earlier rounds still read the remarks the round
// judged, not the latest record of the pull request. Pure: events folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { earlierRoundsOf } from '../../src/brewers/attempt-rounds.ts';
import { routeOf } from '../../src/brewers/attempt-routes.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import { reviewAnswers } from '../../src/engine/review-remarks.ts';
import { reviewReplyEffects } from '../../src/engine/review-reply.ts';
import type { AskedReview, Event } from '../../src/schemas/events.ts';
import {
  answeredRound,
  askedReview,
  doneWith,
  reviewRoute,
  reviewsRead,
} from '../helpers/answered-round.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeReviewThreads } from '../helpers/fake-review-threads.ts';
import { openedOnTap } from '../helpers/open-pull-request.ts';

const batchOf = (events: readonly Event[]): Batch => {
  const found = fold(events).batches.get('b1');
  assert.ok(found, 'the events fold to no batch b1');
  return found;
};

const other: AskedReview = { ...askedReview, id: 90, by: 'bob', body: 'Rename the file.' };
const changed: AskedReview = { ...askedReview, body: 'Name the flag better.' };
const dismissal = doneWith([{ disposition: 'pre-existing', why: 'old' }]);

/** Review 81 sent the batch back and was answered; then a later pass recorded `later`. */
const afterwards = (...later: AskedReview[][]): Event[] => [
  ...openedOnTap(),
  reviewsRead(),
  ...answeredRound(reviewRoute([81]), dismissal),
  ...later.map((reviews) => reviewsRead(reviews)),
];

describe('the reviews a round keeps (#1177, ADR 0432)', () => {
  it('still reads the answered review in the round after a pass recorded no review at all', () => {
    const [answer] = reviewAnswers(batchOf(afterwards([])));
    assert.deepStrictEqual(answer?.reviews, [askedReview]);
  });

  it('still reads it after a pass recorded another review, and keeps both', () => {
    const [answer] = reviewAnswers(batchOf(afterwards([other])));
    assert.deepStrictEqual(answer?.reviews, [askedReview]);
    const batch = batchOf([
      ...afterwards([other]),
      ...answeredRound(reviewRoute([90]), dismissal, undefined, 3),
    ]);
    assert.deepStrictEqual(
      reviewAnswers(batch).map(({ reviews }) => reviews.map(({ id }) => id)),
      [[81], [90]],
    );
  });

  it('reads the latest record of a review a pass recorded again with other text, once', () => {
    const batch = batchOf([
      ...afterwards([changed]),
      ...answeredRound(reviewRoute([81]), dismissal, undefined, 3),
    ]);
    assert.deepStrictEqual(
      reviewAnswers(batch).map(({ reviews }) => reviews),
      [[changed], [changed]],
    );
  });

  it('puts the answered review in the reply after a pass recorded none', async () => {
    const posted: string[] = [];
    const effects = reviewReplyEffects({
      host: {
        find: async () => undefined,
        create: async (_repo, _number, body) => posted.push(body),
      },
      threads: fakeReviewThreads().host,
    });
    const keys = effects
      .due(fold(afterwards([])), 'b1')
      .filter(({ effect }) => effect === 'reply')
      .map((key) => effectKey.encode(key));
    assert.equal(keys.length, 1);
    for (const key of keys) await effects.target.apply(key);
    assert.match(posted[0] ?? '', /review 81 by ada/);
  });

  it('puts the answered review in the route input and in the earlier rounds of a Taster after a pass recorded none', () => {
    const events = [
      ...afterwards([]),
      eventBuilders['step.scheduled']({
        batchId: 'b1',
        stepId: 'taste',
        attempt: 1,
        deadlineAt: '2026-10-15T13:00:00.000Z',
      }),
    ] satisfies Event[];
    const batch = batchOf(events);
    const planned = routeOf(batch, { batchId: 'b1', stepId: 'plan', attempt: 2 }, () => undefined);
    assert.ok(planned?.text.includes('Name the flag.'), planned?.text);
    const rounds = earlierRoundsOf(batch, { batchId: 'b1', stepId: 'taste', attempt: 1 });
    assert.deepStrictEqual(
      rounds.map(({ step }) => step),
      ['plan#2'],
    );
  });
});
