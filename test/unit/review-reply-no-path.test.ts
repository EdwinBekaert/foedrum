// The reply of a review round for a batch that has run no step yet: it holds no path, so it is
// due for nothing.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { reviewReplyEffects } from '../../src/engine/review-reply.ts';
import { fakeReviewThreads } from '../helpers/fake-review-threads.ts';
import { openedOnTap } from '../helpers/open-pull-request.ts';

describe('the reply of a review round for a batch with no path (#1794)', () => {
  it('is due for nothing', () => {
    const state = fold(openedOnTap().slice(0, 2));
    assert.equal(state.batches.get('b1')?.path, undefined);
    const effects = reviewReplyEffects({
      host: { find: async () => undefined, create: async () => 1 },
      threads: fakeReviewThreads().host,
    });
    assert.deepStrictEqual(effects.due(state, 'b1'), []);
  });
});
