// The edges of scripts/check-adr-comments.ts that its first tests leave out: a comment that runs to
// the end of the file, what is and is not a comment in each kind of file, and the shape of the name
// a comment may not hold.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { adrCommentLines, run } from '../../scripts/check-adr-comments.ts';

describe('a comment that runs to the end of the file', () => {
  it('names a line comment in a .jsonc file with no line break after it', () => {
    assert.deepEqual(adrCommentLines('a.jsonc', '{}\n// the cap (ADR 0023)'), [2]);
  });

  it('names a line comment in a shell file with no line break after it', () => {
    assert.deepEqual(adrCommentLines('a.sh', 'true\n# a step (ADR 1893)'), [2]);
  });

  it('names a block comment in a .jsonc file that is never closed', () => {
    assert.deepEqual(adrCommentLines('a.jsonc', '{}\n/* the cap\n(ADR 0023)'), [3]);
  });
});

describe('what is a comment, by kind of file', () => {
  it('reads no block comment in a .grit file', () => {
    assert.deepEqual(adrCommentLines('a.grit', '/* ADR 1893 */ language js\n'), []);
  });

  it('reads no # comment in a .jsonc file and no // comment in a shell file', () => {
    assert.deepEqual(adrCommentLines('a.jsonc', '# ADR 1893\n{}\n'), []);
    assert.deepEqual(adrCommentLines('a.sh', '// ADR 1893\n'), []);
  });

  it('passes a code snippet in backticks in a .grit file that holds a comment sign and an ADR', () => {
    assert.deepEqual(adrCommentLines('a.grit', '`// ADR 1893` where {}\n'), []);
  });

  it('passes a double-quoted string in a .grit file that holds a comment sign and an ADR', () => {
    assert.deepEqual(adrCommentLines('a.grit', 'register_diagnostic(message="// ADR 1893")\n'), []);
  });

  it('passes a string with an escaped quote in a shell file that holds a # and an ADR', () => {
    assert.deepEqual(adrCommentLines('a.sh', 'echo "a \\" # ADR 1893"\n'), []);
  });

  it('names a comment after a string that holds an ADR', () => {
    assert.deepEqual(adrCommentLines('a.sh', 'echo "ADR 1893" # ADR 1894\n'), [1]);
  });
});

describe('the name a comment may not hold', () => {
  it('names a number after ADR with a hyphen, with no space, or after ADRs', () => {
    assert.deepEqual(
      adrCommentLines('a.ts', '// ADR-1893\n// ADR1893\n// ADRs 1893 and 1894\n'),
      [1, 2, 3],
    );
  });

  it('passes a number of two digits and a word that ends in ADR', () => {
    assert.deepEqual(adrCommentLines('a.ts', '// ADR 12 of the batch\n// UPLOADR 1893\n'), []);
  });
});

describe('the files run reads', () => {
  it('reads no file that is not a source file of the guard, so a folder named like one is no error', () => {
    const read: string[] = [];
    const out: string[] = [];
    const code = run({
      list: () => ['src/engine', 'src/notes.md', 'src/a.ts'],
      read: (path) => {
        read.push(path);
        return '// Says why.\n';
      },
      out: (text) => out.push(text),
    });
    assert.deepEqual({ code, read, out }, { code: 0, read: ['src/a.ts'], out: [] });
  });
});
