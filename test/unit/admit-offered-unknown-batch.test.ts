// The guard before append leaves the refusal of an answer for a batch the log never ordered to
// the fold, and does not take it for one whose stop offers no answer (ADR 0491). Pure.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { admit } from '../../src/engine/admit.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';

describe('an answer for a batch that was never ordered', () => {
  it('is refused by the fold, not as an option the batch does not offer', () => {
    const resumed: Event = {
      type: 'batch.resumed',
      batchId: 'b1',
      by: 'octocat',
      via: 'comment',
      action: 'answer',
      findings: { fix: [1], ignore: [2] },
    };
    const decision = admit(fold([]), [resumed]);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    const reason = decision.kind === 'refused' ? decision.reason : '';
    assert.match(reason, /batch b1 was never ordered/, reason);
    assert.doesNotMatch(reason, /does not offer/, reason);
  });
});
