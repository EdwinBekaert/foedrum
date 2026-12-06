// The measure of a merge in the output of the Blender's attempt (#1402, ADR 1402): written by the
// driver beside the out doc's own fields, read by the state machine, which takes nothing it does not
// know for a measure.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ownChangeOf, withOwnChange } from '../../src/engine/own-change.ts';

const outDoc = { status: 'done', summary: 'Merged', assumptions: ['None'] };

describe('the measure of a merge in an output (#1402)', () => {
  it('is written beside the out doc and read back from it', () => {
    for (const measure of ['same', 'differs'] as const) {
      const output = withOwnChange(outDoc, measure);
      assert.deepEqual(output, { ...outDoc, ownChange: measure });
      assert.equal(ownChangeOf(output), measure);
    }
  });

  it('is none for an output that holds none, or a measure the engine does not write', () => {
    assert.equal(ownChangeOf(outDoc), undefined);
    assert.equal(ownChangeOf(null), undefined);
    assert.equal(ownChangeOf({ ...outDoc, ownChange: 'maybe' }), undefined);
    assert.equal(ownChangeOf({ ...outDoc, ownChange: true }), undefined);
  });
});
