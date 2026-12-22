// The repository of a batch the folded state does not hold (#1888): a stocktake's recorded
// repository is read only for a batch that was ordered, so a recorded effect alone names none.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { effectKey } from '../../src/engine/effect-key.ts';
import { emptyState } from '../../src/engine/fold.ts';
import { ownRepoOf } from '../../src/engine/repository-of.ts';
import { recordedKey } from '../../src/engine/stocktake-record.ts';

describe('ownRepoOf of a batch the state does not hold (#1888)', () => {
  it('names no repository, though the ledger records a stocktake for that batch id', () => {
    const recorded = {
      repo: 'acme/web',
      commit: '7'.repeat(40),
      steps: [{ step: 'security', lens: 'diff/security' }],
      earlier: null,
    };
    const state = {
      ...emptyState,
      effects: new Map([[effectKey.encode(recordedKey('12-1')), recorded]]),
    };
    assert.equal(ownRepoOf(state, '12-1'), undefined);
  });
});
