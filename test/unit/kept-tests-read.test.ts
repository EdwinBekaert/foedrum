// Where a line the red step added to a test file is after a later step removed lines from the file
// (ADR 0528): moved up by the lines removed before it, by their line before the change.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { movedLine } from '../../src/checks/kept-tests-read.ts';

describe('movedLine (ADR 0528)', () => {
  it('moves a line up by each line the step removed before it, given out of order', () => {
    assert.equal(movedLine(9, { removedAt: [7, 2, 4] }), 6);
  });

  it('leaves a line that the step removed lines only after', () => {
    assert.equal(movedLine(3, { removedAt: [8, 4] }), 3);
  });

  it('leaves a line that the step removed no line from', () => {
    assert.equal(movedLine(5, {}), 5);
  });

  it('does not count a line removed at the line itself as before it', () => {
    assert.equal(movedLine(5, { removedAt: [5] }), 5);
  });

  it('counts the lines removed before a line, and not the one removed at it', () => {
    assert.equal(movedLine(5, { removedAt: [5, 2] }), 4);
  });
});
