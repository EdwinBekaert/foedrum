// The ellipsis of a cut Stuck line is drawn as three dots, not as a … escape (ADR 0467).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fit } from '../../src/cli/live-line.ts';

describe('fit', () => {
  it('draws the ellipsis of a cut text as three dots, and still escapes any other character outside ASCII', () => {
    assert.equal(
      fit('blocked at gauge: aaaa… (foedrum stuck)', 80),
      'blocked at gauge: aaaa... (foedrum stuck)',
    );
    assert.equal(fit('a…bé…c', 80), 'a...b\\u00e9...c');
  });

  it('cuts the line to the width less one after the dots are written', () => {
    assert.equal(fit('aa…', 5), 'aa..');
  });
});
