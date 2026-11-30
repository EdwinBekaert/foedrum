import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { offered } from '../../src/cli/serve-config.ts';

describe('offered: the recipes a step offers a person to choose from (ADR 0232)', () => {
  it('offers none for a step that has no brewer', () => {
    const brewers = { find: () => undefined, has: () => true };
    assert.deepEqual(offered({ brewers }, 'mash-in', 'innkeep'), []);
  });
});
