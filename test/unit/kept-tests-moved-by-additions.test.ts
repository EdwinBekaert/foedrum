// Where a line the red step added to a test file is after a later step added lines to the file
// (ADR 0528): moved down by the lines added before it, by their line after the change, as it is
// moved up by the lines removed before it (kept-tests-read.test.ts).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { movedLine } from '../../src/checks/kept-tests-read.ts';

describe('movedLine of a file a later step added lines to (ADR 0528)', () => {
  it('moves a line down by every line the step added before it', () => {
    // Five lines at 4 to 8: the line that was 6 is below all of them, at 11.
    assert.equal(movedLine(6, { addedAt: [4, 5, 6, 7, 8] }), 11);
  });

  it('leaves a line that the step added lines only after', () => {
    assert.equal(movedLine(3, { addedAt: [4, 5] }), 3);
    assert.equal(movedLine(3, { addedAt: [9] }), 3);
  });

  it('moves a line below an added line at its own place', () => {
    assert.equal(movedLine(8, { addedAt: [8] }), 9);
  });

  it('moves a line by the added and the removed lines both, given out of order', () => {
    // One line went at 2, so the line is 8 before the additions; two were added at 5 and 7.
    assert.equal(movedLine(9, { removedAt: [2], addedAt: [7, 5] }), 10);
  });
});
