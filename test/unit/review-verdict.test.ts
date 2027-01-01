// The head a verdict is asked of, and what holds a pull request back from one: decided on the
// state folded from the events of a batch on tap. No process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Batch, fold, type State } from '../../src/engine/fold.ts';
import { heldBesideChecks } from '../../src/engine/merge-brief.ts';
import { awaitsVerdict, presentHead } from '../../src/engine/review-verdict.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  briefed,
  checksFinished,
  firstHead,
  fixPullRequest,
  openedOnTap,
  passedCheck,
  pushed,
  secondHead,
  theirHead,
} from '../helpers/open-pull-request.ts';

const folded = (events: readonly Event[]): { state: State; batch: Batch } => {
  const state = fold(events);
  const batch = state.batches.get('b1') ?? assert.fail('no batch b1');
  return { state, batch };
};

describe('the head a verdict is asked of', () => {
  it('is the commit a push found the branch moved to, not the one the batch made', () => {
    const { state, batch } = folded([
      ...openedOnTap(),
      pushed('b1', secondHead, 2, { moved: theirHead }),
    ]);

    assert.equal(presentHead(state, batch, fixPullRequest), theirHead);
  });

  it('waits for no verdict on a head the batch pushed after an old verdict on a head pushed by hand', () => {
    // The brief was posted while the Barkeeper did not decide what is ready.
    const { state, batch } = folded([
      ...briefed([...openedOnTap(), checksFinished('b1', firstHead, [passedCheck])]),
      eventBuilders['pull_request.verdict_given']({
        batchId: 'b1',
        pullRequest: fixPullRequest,
        head: theirHead,
      }),
      pushed('b1', secondHead, 2),
      checksFinished('b1', secondHead, [passedCheck]),
    ]);

    assert.equal(awaitsVerdict(state, batch, fixPullRequest), false);
  });
});

describe("a person's skip of a head", () => {
  it('lifts no hold of a recorded review on a later head', () => {
    const { batch } = folded([
      ...openedOnTap(),
      eventBuilders['pull_request.reviews_read']({
        batchId: 'b1',
        pullRequest: fixPullRequest,
        reviews: [{ id: 81, by: 'ada', body: 'Rename it.', comments: [] }],
      }),
      pushed('b1', secondHead, 2),
    ]);
    const skipped: Batch = {
      ...batch,
      pullRequestLeft: { pullRequest: fixPullRequest, head: firstHead },
    };

    assert.equal(heldBesideChecks(skipped, fixPullRequest, secondHead), true);
  });
});
