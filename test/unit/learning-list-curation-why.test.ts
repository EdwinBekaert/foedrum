// Why a curation a person left out is held back (ADR 1189): it cites no batch, so the line says how
// many batches came after the answer, where a rule's says how many cite it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkProposals } from '../../src/engine/learning-list.ts';
import type { Proposed } from '../../src/schemas/learning-list.ts';

const batches = ['b1', 'b2', 'b3', 'b4', 'b5'].map((id) => ({ id, signed: false }));
const left = { id: 'retire-old-poll-rule', batch: 'b2', answeredAt: 4, sources: [] };

const retire: Proposed = {
  id: 'retire-old-poll-rule',
  kind: 'retire',
  text: 'No attempt was given it in 14 attempts of 6 batches',
  scope: 'every lens',
  rules: ['old-poll-rule'],
};

const rule: Proposed = {
  id: 'narrow',
  kind: 'rule',
  text: 'narrow text',
  scope: 'src',
  recipe: 'nip',
  sources: [{ batch: 'b1', step: 'taste', attempt: 1 }],
};

describe('checkProposals: the reason a proposal is left out (ADR 1189)', () => {
  it('says how many batches came after the answer that left a curation out', () => {
    const { refused } = checkProposals([retire], { batches, rejected: [left] }, 2);
    assert.deepEqual(refused, [
      { id: 'retire-old-poll-rule', why: '1 of 2 batches came after the answer that left it out' },
    ]);
  });

  it('still says how many batches cite a rule that too few cite', () => {
    const { refused } = checkProposals([rule], { batches, rejected: [] }, 2);
    assert.deepEqual(refused, [{ id: 'narrow', why: '1 of 2 batches that count cite it' }]);
  });
});
