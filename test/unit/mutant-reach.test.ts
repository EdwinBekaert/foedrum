// Whether a line ran in the V8 coverage of one test file's process (ADR 0303): runsLine reads a
// source's lines against the ranges V8 reports, in UTF-16 offsets. Pure: no file, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Range, runsLine } from '../../src/checks/mutant-reach.ts';

const range = (startOffset: number, endOffset: number, count: number): Range => ({
  startOffset,
  endOffset,
  count,
});

// Offsets: `a` 0, line break 1, indentation 2 and 3, `b` 4, line break 5, `c` 6.
const THREE = 'a\n  b\nc';

describe('runsLine: the range a character lies in', () => {
  it('reads a line no range holds as not run', () => {
    assert.equal(runsLine(THREE, [], 1), false);
    assert.equal(runsLine(THREE, [range(0, 1, 1)], 3), false);
  });

  it('reads a line a range that ran holds as run', () => {
    const ranges = [range(0, THREE.length, 1)];
    for (const line of [1, 2, 3]) assert.equal(runsLine(THREE, ranges, line), true, String(line));
  });

  it('reads a line a range that never ran holds as not run', () => {
    assert.equal(runsLine(THREE, [range(0, THREE.length, 0)], 2), false);
  });

  it('takes the innermost range: a nested range that never ran hides the outer one that ran', () => {
    const ranges = [range(0, THREE.length, 1), range(4, 5, 0)];
    assert.equal(runsLine(THREE, ranges, 2), false);
    assert.equal(runsLine(THREE, ranges, 1), true);
    assert.equal(runsLine(THREE, ranges, 3), true);
  });

  it('takes the innermost range: a nested range that ran shows through an outer one that never did', () => {
    const ranges = [range(0, THREE.length, 0), range(4, 5, 1)];
    assert.equal(runsLine(THREE, ranges, 2), true);
    assert.equal(runsLine(THREE, ranges, 1), false);
  });

  it('takes the later of two ranges of one width', () => {
    assert.equal(runsLine(THREE, [range(4, 5, 1), range(4, 5, 0)], 2), false);
    assert.equal(runsLine(THREE, [range(4, 5, 0), range(4, 5, 1)], 2), true);
  });

  it("holds a range's end offset outside it", () => {
    assert.equal(runsLine('a\nb', [range(0, 2, 1)], 2), false);
    assert.equal(runsLine('a\nb', [range(0, 3, 1)], 2), true);
  });
});

describe('runsLine: what counts of a line', () => {
  it('reads a line by its code, not by the indentation a range that ran holds', () => {
    // The indentation lies in the outer range that ran; only `b` lies in the one that never did.
    assert.equal(runsLine(THREE, [range(0, THREE.length, 1), range(4, 5, 0)], 2), false);
  });

  it('reads a line as run when any one of its characters ran', () => {
    assert.equal(runsLine('x y', [range(0, 3, 0), range(2, 3, 1)], 1), true);
    assert.equal(runsLine('x y', [range(0, 3, 0), range(1, 2, 1)], 1), false);
  });

  it('reads a blank line as not run, a line break at the end of a line too', () => {
    assert.equal(runsLine('a\n\nb', [range(0, 4, 1)], 2), false);
    assert.equal(runsLine('a\r\nb', [range(1, 2, 1)], 1), false);
  });
});

describe('runsLine: a line the file has or has not', () => {
  it('reads the last line, with or without a line break after it', () => {
    assert.equal(runsLine('a\nb', [range(2, 3, 1)], 2), true);
    assert.equal(runsLine('a\nb\n', [range(2, 3, 1)], 2), true);
  });

  it('answers undefined for a line past the last', () => {
    assert.equal(runsLine('a\nb', [range(0, 3, 1)], 3), undefined);
    assert.equal(runsLine('', [], 2), undefined);
  });

  it('counts the empty line after a final line break as a line', () => {
    assert.equal(runsLine('a\n', [range(0, 2, 1)], 2), false);
    assert.equal(runsLine('a\n', [range(0, 2, 1)], 3), undefined);
  });
});

describe('runsLine: a byte order mark', () => {
  // V8 compiles the text after the mark, so its offsets do not count it.
  const mark = String.fromCodePoint(0xfeff);

  it('maps a range of the compiled text onto the lines after the mark', () => {
    assert.equal(runsLine(`${mark}a\nb`, [range(0, 1, 1)], 1), true);
    assert.equal(runsLine(`${mark}a\nb`, [range(2, 3, 1)], 2), true);
    assert.equal(runsLine(`${mark}a\nb`, [range(0, 1, 1)], 2), false);
  });

  it('counts the lines of the text after the mark', () => {
    assert.equal(runsLine(`${mark}a`, [range(0, 1, 1)], 2), undefined);
  });
});
