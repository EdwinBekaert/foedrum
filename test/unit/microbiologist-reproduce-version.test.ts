// A brewer's version is bumped when its prompt's text changes, and this one's changed at version 3.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

describe("the default reproducing Microbiologist's version", () => {
  it('is past 3, for the text changed since', () => {
    const { version } = shippedBrewer('microbiologist-reproduce').brewer;
    assert.ok(version > 3, String(version));
  });
});
