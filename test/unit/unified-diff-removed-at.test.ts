// The line before the change of each line a round removed, which a kept verdict is mapped by
// (ADR 0488): read from the hunks' numbers, over several removed lines, several hunks and context.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseDiff } from '../../src/formats/unified-diff.ts';

const diff = [
  'diff --git a/src/add.mjs b/src/add.mjs',
  '--- a/src/add.mjs',
  '+++ b/src/add.mjs',
  '@@ -2,2 +1,0 @@',
  '-b',
  '-c',
  '@@ -5 +3,0 @@',
  '-e',
  '@@ -7,3 +5 @@',
  ' g',
  '-h',
  '-i',
  '',
].join('\n');

describe('parseDiff, the lines before the change of the removed lines (ADR 0488)', () => {
  it('numbers each removed line of a hunk, of every hunk, and past a context line, when asked', () => {
    const [file] = parseDiff(diff, true);
    assert.deepEqual(file?.removed, ['b', 'c', 'e', 'h', 'i']);
    assert.deepEqual(file?.removedAt, [2, 3, 5, 8, 9]);
  });

  it('gives none when not asked', () => {
    const [file] = parseDiff(diff);
    assert.deepEqual(file?.removed, ['b', 'c', 'e', 'h', 'i']);
    assert.equal(file !== undefined && 'removedAt' in file, false);
  });
});
