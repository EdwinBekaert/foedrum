// A closing keyword before an issue reference, removed from text a model wrote (order #1731).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withoutClosingKeywords } from '../../src/engine/plain-within.ts';

describe('withoutClosingKeywords', () => {
  it('removes the keyword before an issue number and keeps the rest', () => {
    assert.equal(withoutClosingKeywords('see closes #5 here'), 'see #5 here');
  });

  it('removes a keyword that the removal of another leaves before the reference', () => {
    assert.equal(withoutClosingKeywords('closes closes #3'), '#3');
  });

  it('removes a keyword glued to its issue reference, which GitHub reads as a closing keyword', () => {
    assert.equal(withoutClosingKeywords('see closes#5 here'), 'see #5 here');
  });

  it('keeps a keyword that no issue reference follows: regression test', () => {
    assert.equal(withoutClosingKeywords('it closes the loop'), 'it closes the loop');
  });
});
