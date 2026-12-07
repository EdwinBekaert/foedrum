// scripts/check-same-words.ts without a process: the page names and texts are injected.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { run, sameWords, sameWordsArgs } from '../../scripts/check-same-words.ts';

describe('sameWords', () => {
  it('is true for the same text', () => {
    assert.equal(sameWords('One two. Three.\n', 'One two. Three.\n'), true);
  });

  it('is true for a paragraph on one line and the same paragraph split after each sentence', () => {
    assert.equal(sameWords('One two. Three four. Five.\n', 'One two.\nThree four.\nFive.\n'), true);
  });

  it('is true when the page gained a final line break', () => {
    assert.equal(sameWords('One two.', 'One two.\n'), true);
  });

  it('is true when the page lost a final line break', () => {
    assert.equal(sameWords('One two.\n', 'One two.'), true);
  });

  it('is true when the page lost its leading blank lines', () => {
    assert.equal(sameWords('\n\nOne two.\n', 'One two.\n'), true);
  });

  it('is false when a word is changed', () => {
    assert.equal(sameWords('One two. Three.\n', 'One two.\nFour.\n'), false);
  });

  it('is false when the last word is dropped', () => {
    assert.equal(sameWords('One two. Three four.\n', 'One two.\nThree\n'), false);
  });

  it('is false when a word is added', () => {
    assert.equal(sameWords('One two.\n', 'One two.\nThree.\n'), false);
  });

  it('is false when two words are run together', () => {
    assert.equal(sameWords('One two.\n', 'Onetwo.\n'), false);
  });

  it('is false when two words change places', () => {
    assert.equal(sameWords('One two. Three.\n', 'Three.\nOne two.\n'), false);
  });

  it('is false when a word changes only in its case', () => {
    assert.equal(sameWords('One two.\n', 'One Two.\n'), false);
  });
});

describe('sameWordsArgs', () => {
  const sha = 'a'.repeat(40);

  it('is the base commit it is given', () => {
    assert.deepEqual(sameWordsArgs([sha]), { base: sha });
  });

  it('is a SHA-256 commit id of 64 characters', () => {
    const long = 'b'.repeat(64);
    assert.deepEqual(sameWordsArgs([long]), { base: long });
  });

  it('throws for an id of 63 characters', () => {
    assert.throws(() => sameWordsArgs(['b'.repeat(63)]), /full commit id/);
  });

  it('throws a usage line for no argument', () => {
    assert.throws(() => sameWordsArgs([]), /usage/);
  });

  it('throws a usage line for two arguments', () => {
    assert.throws(() => sameWordsArgs([sha, sha]), /usage/);
  });

  it('throws unless the base is a full commit id', () => {
    assert.throws(() => sameWordsArgs(['main']), /full commit id/);
  });

  it('throws for an option, which git would read as one', () => {
    assert.throws(() => sameWordsArgs(['--output=x']), /full commit id/);
  });
});

describe('node scripts/check-same-words.ts', () => {
  const runWith = (before: Record<string, string>, after: Record<string, string>) => {
    const out: string[] = [];
    const code = run({
      list: () => Object.keys(after),
      before: (path) => before[path] ?? '',
      after: (path) => after[path] ?? '',
      out: (text) => out.push(text),
    });
    return { code, out: out.join('') };
  };

  it('exits 0 and prints nothing when every page keeps its words', () => {
    assert.deepEqual(
      runWith(
        { 'docs/design/a.md': 'One. Two.\n', 'docs/design/b.md': 'Three.\n' },
        { 'docs/design/a.md': 'One.\nTwo.\n', 'docs/design/b.md': 'Three.\n' },
      ),
      { code: 0, out: '' },
    );
  });

  it('exits 1 naming the page whose words changed, and no other', () => {
    const { code, out } = runWith(
      { 'docs/design/a.md': 'One. Two.\n', 'docs/design/b.md': 'Three.\n' },
      { 'docs/design/a.md': 'One.\nTwo.\n', 'docs/design/b.md': 'Four.\n' },
    );
    assert.equal(code, 1);
    assert.match(out, /^docs\/design\/b\.md: /);
    assert.doesNotMatch(out, /a\.md/);
  });
});
