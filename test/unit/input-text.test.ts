// The limits and filters the texts of an attempt's inputs share: a text held to its bytes, model
// text on one line, outside text indented, and a reason that looks like a secret left out.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  bounded,
  flatLine,
  indented,
  MAX_ROUTE_INPUT_BYTES,
  unlessSecret,
} from '../../src/formats/input-text.ts';

describe('the helpers of an input text', () => {
  it('puts a text on one line, its runs of space one each', () => {
    assert.equal(flatLine('  a\r\n\tb   c\n'), 'a b c');
  });

  it('indents every line, after any line break', () => {
    assert.equal(indented('a\nb\rc\u2028d'), '    a\n    b\r    c\u2028    d');
  });

  it('holds a route input to 64 KiB', () => {
    assert.equal(MAX_ROUTE_INPUT_BYTES, 65_536);
  });

  it('leaves out a reason that looks like a secret, and keeps any other', () => {
    const planted = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_');
    assert.equal(
      unlessSecret(`the push used ${planted}`),
      '[left out: a reason that looks like a secret]',
    );
    assert.equal(unlessSecret('the push was refused'), 'the push was refused');
  });

  it('gives a text within its limit as it is', () => {
    assert.equal(bounded('abc', 3, 'docs input'), 'abc');
  });

  it('cuts a longer text between characters and says what it was cut for', () => {
    const note = "\n[cut: the rest is past the docs input's limit of 80 bytes]";
    // The room left ends inside a two-byte character, which goes whole.
    const room = 80 - Buffer.byteLength(note);
    const text = `${'a'.repeat(room - 1)}é${'b'.repeat(80)}`;
    assert.equal(bounded(text, 80, 'docs input'), `${'a'.repeat(room - 1)}${note}`);
  });
});
