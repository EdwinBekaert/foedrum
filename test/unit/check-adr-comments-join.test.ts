// How adrCommentLines joins the lines of a comment: only a comment that starts its own line goes
// on the comment line above it, and a line is named once.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { adrCommentLines } from '../../scripts/check-adr-comments.ts';

const lines = (...parts: string[]): string => `${parts.join('\n')}\n`;

describe('adrCommentLines, the join of comment lines', () => {
  it('passes a comment that ends with ADR when a comment after code on the next line starts with a number', () => {
    assert.deepEqual(
      adrCommentLines('src/a.ts', lines('// not an ADR', 'const a = 1; // 1893 is just a year.')),
      [],
    );
  });

  it('names a wrapped ADR when the comment lines have Windows line ends', () => {
    assert.deepEqual(adrCommentLines('src/a.ts', '// Plans again (ADR\r\n// 0286).\r\n'), [1]);
  });

  it('names a line once when two block comments on it each name an ADR', () => {
    assert.deepEqual(adrCommentLines('src/a.ts', lines('/* ADR 0299 */ /* ADR 0300 */')), [1]);
  });
});
