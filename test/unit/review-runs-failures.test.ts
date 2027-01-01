// The runs of reviews that end otherwise than their session says: one serve stopped, and one whose
// start or end the store cannot record, where serve is told and the run still settles.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ReviewRunEvent } from '../../src/engine/review-runs.ts';
import { reviewRunsOver, stateAskingReview } from '../helpers/review-runs.ts';
import { handHead, reviewDone } from '../helpers/review-verdict.ts';

describe('a review serve stopped while it ran', () => {
  it('is recorded as stopped by serve, whatever its session still answered', async () => {
    const stop = new AbortController();
    const recorded: ReviewRunEvent[] = [];
    const runs = reviewRunsOver(stateAskingReview(handHead), {
      record: async (event) => void recorded.push(event),
      session: async () => {
        stop.abort();
        return reviewDone();
      },
      signal: stop.signal,
    });
    runs.poll();
    await runs.settled();

    assert.deepEqual(
      recorded.flatMap((event) => (event.type === 'pull_request.review_ended' ? [event.end] : [])),
      [{ kind: 'failed', reason: 'serve stopped while it ran' }],
    );
  });
});

describe('a review whose record cannot be written', () => {
  const unwritable = async (): Promise<never> => {
    throw new Error('the store is locked');
  };

  it('tells what failed, and does not start the review again', async () => {
    const told: { what: string; error: unknown }[] = [];
    let sessions = 0;
    const runs = reviewRunsOver(stateAskingReview(handHead), {
      record: unwritable,
      session: async () => {
        sessions += 1;
        throw new Error('no session may start');
      },
      failed: (what, error) => told.push({ what, error }),
    });
    runs.poll();
    await runs.settled();

    assert.equal(told.length, 1);
    assert.match(told[0]?.what ?? '', /review 1 of 12-1/);
    assert.match(String(told[0]?.error), /the store is locked/);
    // Its start was not recorded, so it was never run.
    assert.equal(sessions, 0);
  });

  it('settles with nobody to tell', async () => {
    const runs = reviewRunsOver(stateAskingReview(handHead), { record: unwritable });
    runs.poll();
    await runs.settled();
  });
});
