// A round that dismissed every survivor the mutant step sent it for is known by its out doc; a step
// with no round that succeeded has none to know (#1965).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dismissedSurvivorsSentBack } from '../../src/checks/step-commits.ts';
import { attemptOf, batchOf } from '../helpers/rewind-events.ts';

describe('dismissedSurvivorsSentBack', () => {
  it('is false for a step the batch holds no attempt of', () => {
    const batch = batchOf(attemptOf('green', 1));
    assert.equal(dismissedSurvivorsSentBack(batch, 'gauge', 'red'), false);
  });

  it('is false for a step none of whose attempts succeeded', () => {
    const batch = batchOf(
      attemptOf('gauge', 1, {}, { kind: 'failed', retryable: false, reason: 'no commit' }),
    );
    assert.equal(dismissedSurvivorsSentBack(batch, 'gauge', 'red'), false);
  });

  it('is false for a round that succeeded and that no route sent back', () => {
    const batch = batchOf(attemptOf('gauge', 1));
    assert.equal(dismissedSurvivorsSentBack(batch, 'gauge', 'red'), false);
  });
});
