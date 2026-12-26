// The blobs read in parts, where git is stopped for a blob that fits the cap as stored and passes it
// once its bytes are decoded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readBlobs, type SizedBlob } from '../../src/workspace/git-blobs.ts';

const small: SizedBlob = { path: 'small.txt', blob: 'a'.repeat(40), size: 5 };
// Printed with its frame of 50 bytes it passes 200 only at three bytes a byte, not at two.
const binary: SizedBlob = { path: 'binary.png', blob: 'b'.repeat(40), size: 60 };

describe('readBlobs: a blob too big to print even alone', () => {
  it('is left out when only its bytes decoded to three each pass the cap, and the others are read', async () => {
    const partBytes = 200;
    const decoded = new Map([
      [small.blob, 'hello'],
      // A byte that is not UTF-8 is decoded as U+FFFD, three bytes.
      [binary.blob, '\uFFFD'.repeat(binary.size)],
    ]);
    const sizes = new Map([small, binary].map(({ blob, size }) => [blob, size]));
    const texts = await readBlobs([small, binary], {
      partBytes,
      print: async (stdin) => {
        const stdout = stdin
          .split('\n')
          .filter((id) => id !== '')
          .map((id) => `${id} blob ${sizes.get(id)}\n${decoded.get(id)}\n`)
          .join('');
        return Buffer.byteLength(stdout) > partBytes
          ? { tooMuch: new Error('git wrote more than 200 bytes of output') }
          : { stdout };
      },
    });
    assert.deepEqual(texts, [{ path: 'small.txt', text: 'hello' }]);
  });
});
