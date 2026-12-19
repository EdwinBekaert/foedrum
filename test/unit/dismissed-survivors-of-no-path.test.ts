// A batch with no path yet has no attempt of the mutant step, so no survivor a round dismissed (#1992).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dismissedSurvivorsOf } from '../../src/engine/mutant-rounds.ts';
import { batchOf } from '../helpers/rewind-events.ts';

describe('dismissedSurvivorsOf', () => {
  it('is empty for a batch that has no path', () => {
    const batch = batchOf([]);
    assert.equal(batch.path, undefined);
    assert.deepStrictEqual(dismissedSurvivorsOf(batch, 'mutants'), []);
  });
});
