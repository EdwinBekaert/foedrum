// The edges of a review that joins a round sent back for its failing checks (#1485, ADR 1485): what
// answers its remarks with no commit, which rounds take a review on and which answer one, and what
// the brewer is told of the body beside the check. The main cases are in review-joins-checks-round.
// All state is the fold's own, from the events of a crashed attempt and its retry.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { noCommitAnswersOf } from '../../src/brewers/attempt-plan.ts';
import { type AttemptFacts, settleAttempt } from '../../src/engine/brewer-runner.ts';
import { type Batch, fold } from '../../src/engine/fold.ts';
import { reviewAnswers } from '../../src/engine/review-remarks.ts';
import type { AskedReview, Event, ScheduleRoute } from '../../src/schemas/events.ts';
import { OutDocFrontmatter } from '../../src/schemas/out-doc.ts';
import {
  answeredRound,
  checksRoute,
  doneWith,
  reviewRoute,
  reviewsRead,
} from '../helpers/answered-round.ts';
import { promptOf } from '../helpers/brewmaster-plans.ts';
import { outDoc } from '../helpers/fake-brewer-runner.ts';
import {
  checksFinished,
  failedCheck,
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
} from '../helpers/open-pull-request.ts';
import { ended, running } from '../helpers/plan-attempts.ts';
import { crashed } from '../helpers/session-events.ts';

/** Review 95, read while a round brews: a body and no comment. */
const bodyOnly: AskedReview = {
  id: 95,
  by: 'dave',
  commit: firstHead,
  body: 'Rename it.',
  comments: [],
};
/** Review 96, read after review 95. */
const second: AskedReview = { ...bodyOnly, id: 96, body: 'Move it.' };

const batchOf = (events: readonly Event[]): Batch => {
  const found = fold([...events]).batches.get('b1');
  assert.ok(found, 'the events fold to no batch b1');
  return found;
};

/** A status no Actions run backs: a failed one cannot run again. */
const status = { name: 'ci / status', kind: 'status', conclusion: 'failure' } as const;

/**
 * The round for the failing checks that crashed after review 95 was read while it brewed, then its
 * retry, attempt 3, which took the review on; the retry resumes the session of attempt 2 unless
 * `fresh`.
 */
const retried = (checks = [failedCheck], fresh = false): Event[] => [
  ...openedOnTap(),
  checksFinished('b1', firstHead, checks),
  ...running(2, { route: checksRoute() }),
  reviewsRead([bodyOnly]),
  ended(2, crashed),
  ...running(3, { retry: true }, fresh ? undefined : 2),
];
const retry = { batchId: 'b1', stepId: 'plan', attempt: 3 };

describe('the answers of a failing-check round that took a review on, with no commit (ADR 1485)', () => {
  it('names not-this-changes for the check, then dismissed and pre-existing for the body', () => {
    assert.deepStrictEqual(noCommitAnswersOf(batchOf(retried()), retry), [
      'not-this-changes',
      'dismissed',
      'pre-existing',
    ]);
  });

  it('names dismissed and pre-existing alone when no rerun follows the check', () => {
    assert.deepStrictEqual(noCommitAnswersOf(batchOf(retried([failedCheck, status])), retry), [
      'dismissed',
      'pre-existing',
    ]);
  });

  it('names not-this-changes alone for the first attempt, which a review read while it brewed did not join', () => {
    const batch = batchOf(retried().slice(0, -2));
    assert.deepStrictEqual(noCommitAnswersOf(batch, { ...retry, attempt: 2 }), [
      'not-this-changes',
    ]);
  });

  describe('what the runner settles a done with no commit by', () => {
    const settled = (dispositions: unknown[]) => {
      const batch = batchOf(retried());
      const facts: AttemptFacts = {
        exit: { kind: 'exited', code: 0 },
        outDoc: outDoc({ status: 'done', summary: 'Judged', dispositions }),
        commits: { kind: 'counted', count: 0 },
        denials: 0,
        deniedTools: [],
        turns: 3,
      };
      return settleAttempt(facts, {
        outDoc: { file: 'out.md', schema: OutDocFrontmatter },
        commitsSince: 'c0ffee0',
        findingsRoute: { from: OPEN, findings: [{}, {}] },
        answers: noCommitAnswersOf(batch, retry),
      }).kind;
    };
    const judged = { disposition: 'not-this-changes', why: 'A runner limit' };
    const dismissed = { disposition: 'dismissed', why: 'The name is the order’s own' };

    it('accepts the check judged not this change’s and the body dismissed', () => {
      assert.equal(settled([judged, dismissed]), 'succeeded');
    });

    it('refuses the check judged not this change’s alone, which leaves the body unanswered', () => {
      assert.equal(settled([judged]), 'blocked');
    });
  });
});

describe('which rounds answer or take on a review beside a failing-check round (ADR 1485)', () => {
  for (const cause of ['conflict', 'merged_check'] as const) {
    it(`answers no remark of a round sent back for a ${cause}`, () => {
      const route: ScheduleRoute = {
        from: OPEN,
        why: 'pull_request',
        pullRequest: fixPullRequest,
        head: firstHead,
        cause,
        tip: firstHead,
      };
      const events = [
        ...openedOnTap(),
        reviewsRead([bodyOnly]),
        ...answeredRound(route, doneWith([{ disposition: 'fixed' }, { disposition: 'fixed' }])),
      ];
      assert.deepStrictEqual(reviewAnswers(batchOf(events)), []);
    });
  }

  it('keeps no review for a findings round that follows a round sent back for its checks, nor for its retry', () => {
    const batch = batchOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...running(2, { route: checksRoute() }),
      ended(2, { kind: 'succeeded', output: null }),
      reviewsRead([bodyOnly]),
      ...running(3, { route: { from: 'taste', why: 'findings' } }),
      reviewsRead([bodyOnly, second]),
      ended(3, crashed),
      ...running(4, { retry: true }, 3),
    ]);
    assert.equal(batch.steps.get('plan')?.joined, undefined);
  });

  it('keeps the review for the retry of a review round, as before, and for no other', () => {
    const batch = batchOf([
      ...openedOnTap(),
      reviewsRead([bodyOnly]),
      ...running(2, { route: reviewRoute([95]) }),
      reviewsRead([bodyOnly, second]),
      ended(2, crashed),
      ...running(3, { retry: true }, 2),
    ]);
    assert.deepStrictEqual(
      batch.steps.get('plan')?.joined,
      new Map([[3, { pullRequest: fixPullRequest, reviews: [96] }]]),
    );
  });
});

describe('what the brewer of a failing-check round is told of the review it took on (ADR 1485)', () => {
  const told =
    /give the failed check its disposition first, with no file, then a review’s body its own/;

  it('tells the resumed retry to answer the body apart from the check, and that a body left alone stays open', async () => {
    const prompt = await promptOf(retried(), 3);
    assert.match(prompt, told);
    assert.match(prompt, /A body you give none stays open/);
  });

  it('gives the retry on a fresh session the failed check, the review it took on and the line about the body, once each', async () => {
    const prompt = await promptOf(retried([failedCheck], true), 3);
    assert.equal(prompt.match(/ci \/ test \(check run\): failure/g)?.length, 1);
    assert.equal(prompt.match(/- Review 95 by dave on c{40}:\n {4}Rename it\./g)?.length, 1);
    assert.equal(prompt.match(told)?.length, 1);
  });

  it('does not tell the retry of a review round to answer a check first', async () => {
    const events = [
      ...openedOnTap(),
      reviewsRead([bodyOnly]),
      ...running(2, { route: reviewRoute([95]) }),
      reviewsRead([bodyOnly, second]),
      ended(2, crashed),
      ...running(3, { retry: true }, 2),
    ];
    const prompt = await promptOf(events, 3);
    assert.match(prompt, /- Review 96 by dave on c{40}:\n {4}Move it\./);
    assert.doesNotMatch(prompt, told);
  });
});
