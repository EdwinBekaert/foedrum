// An exception that one batch cites is refused by the layer check too (#2061), so it never reaches a
// person where the store's count is not asked (no `lessonRepeats`). Pure: proposals and listed rules in.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkLayers } from '../../src/engine/learning-list.ts';
import { exceptionProposal } from '../helpers/exception-proposal.ts';

const cite = (batch: string, attempt = 1) => ({ batch, step: 'taste', attempt });

const listed = [{ layer: 'brewery', rule: { id: 'poll-rule' } }];

describe('checkLayers: an exception needs two distinct batches (#2061)', () => {
  it('refuses an exception whose sources are two attempts of one batch', () => {
    const result = checkLayers(
      [exceptionProposal({ id: 'one-batch', sources: [cite('1-1', 1), cite('1-1', 2)] })],
      listed,
    );
    assert.deepEqual(result.kept, []);
    assert.deepEqual(result.refused, [
      { id: 'one-batch', why: 'only 1 batch cites it, and an exception needs 2' },
    ]);
  });

  it('keeps an exception whose sources are two batches', () => {
    const result = checkLayers(
      [exceptionProposal({ id: 'two-batches', sources: [cite('1-1'), cite('2-1')] })],
      listed,
    );
    assert.deepEqual(
      result.kept.map(({ id }) => id),
      ['two-batches'],
    );
    assert.deepEqual(result.refused, []);
  });
});
