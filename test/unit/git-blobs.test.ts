import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { blobTexts } from '../../src/workspace/git-blobs.ts';

describe('blobTexts: what git cat-file --batch printed', () => {
  const blobs = [
    { path: '.foedrum/house-yeast/a.md', blob: 'aaaa' },
    { path: '.foedrum/house-yeast/b.md', blob: 'bbbb' },
  ];

  it('reads each blob by its size in bytes, with text past one byte a character', () => {
    const a = 'Amounts are in cents: 5 €.\n';
    const b = 'Second\nrule\n';
    const batch = `aaaa blob ${Buffer.byteLength(a)}\n${a}\nbbbb blob ${Buffer.byteLength(b)}\n${b}\n`;
    assert.deepEqual(blobTexts(blobs, batch), [
      { path: '.foedrum/house-yeast/a.md', text: a },
      { path: '.foedrum/house-yeast/b.md', text: b },
    ]);
  });

  it('leaves out a blob that is not UTF-8 as unreadable, and reads the blobs after it', () => {
    // A byte that is not UTF-8 (0xE9, an é in Windows-1252) reaches it as U+FFFD, three bytes for
    // the one git counted.
    const batch = 'aaaa blob 5\ncaf�!\nbbbb blob 2\ny\n\n';
    assert.deepEqual(blobTexts(blobs, batch), [
      { path: '.foedrum/house-yeast/a.md', unreadable: 'it is not UTF-8 text' },
      { path: '.foedrum/house-yeast/b.md', text: 'y\n' },
    ]);
    assert.deepEqual(blobTexts(blobs, 'aaaa blob 1\nx\nbbbb blob 1\n�\n')[1], {
      path: '.foedrum/house-yeast/b.md',
      unreadable: 'it is not UTF-8 text',
    });
  });

  it('throws on a missing object, another id or output cut short', () => {
    assert.throws(() => blobTexts(blobs, 'aaaa missing\nbbbb blob 1\nx\n'), /aaaa/);
    assert.throws(() => blobTexts(blobs, 'cccc blob 1\nx\nbbbb blob 1\ny\n'), /aaaa/);
    assert.throws(() => blobTexts(blobs, 'aaaa blob 1\nx\nbbbb blob 10\ny\n'), /bbbb/);
  });

  it('throws on an empty blob whose line feed is missing before the next header', () => {
    // git prints an empty blob as its header and two line feeds; here the next header follows the
    // first line feed at once.
    assert.throws(() => blobTexts(blobs, 'aaaa blob 0\nbbbb blob 1\nx\n'), /aaaa/);
  });
});
