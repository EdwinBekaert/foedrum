// The `today` setup's pinned Taster text asks for the confidence the finding schema requires
// (#817, ADR 0817).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { askingConfidence } from '../../scripts/tasting-compare/real.ts';

describe('the pinned Taster of the `today` setup (#817)', () => {
  const pinned = 'You are a Taster.\n\nEnd with done.\n\n\n';

  it('keeps its text and then asks for a confidence from 0 to 1 that moves no verdict', () => {
    const asked = askingConfidence(pinned);
    assert.ok(asked.startsWith('You are a Taster.\n\nEnd with done.\n\nEvery finding'));
    assert.match(asked, /required "confidence": a number from 0 to 1/);
    assert.match(asked, /moves nothing/);
    assert.ok(asked.endsWith('\n'));
    assert.ok(!asked.endsWith('\n\n'));
  });
});
