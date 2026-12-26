// The fence around a text that may hold fences of its own (fenceAround).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fenceAround } from '../../src/engine/code-fence.ts';

describe('fenceAround', () => {
  it('fences a text of 200,000 separate runs of backticks, one longer than the longest of them', () => {
    // More runs than one call takes as arguments; the longest comes last.
    const text = `${'` '.repeat(199_999)}\`\`\`\``;
    assert.equal(fenceAround(text), '`````');
  });
});
