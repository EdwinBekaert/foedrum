// The survivors of the mutant step whose findings route sent a Gauger round back (ADR 1897).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { survivorsSentBack } from '../../src/checks/step-commits.ts';
import { attemptOf, batchOf } from '../helpers/rewind-events.ts';

describe('survivorsSentBack', () => {
  it('has none for a step the batch never ran', () => {
    const batch = batchOf(attemptOf('gauge', 1));
    assert.deepEqual(survivorsSentBack(batch, 'no-such-step'), []);
  });

  it('has none for a round no findings route sent', () => {
    const batch = batchOf(attemptOf('gauge', 1));
    assert.deepEqual(survivorsSentBack(batch, 'gauge'), []);
  });
});
