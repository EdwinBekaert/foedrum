// The out doc contract every prompt ends with lets a brewer use a blocker kind its own prompt names,
// such as `unchanged` (#1689), so it does not fall back to `divergence`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { outDocContract } from '../../src/brewers/attempt-session.ts';

describe('the out doc contract and a blocker kind of the brewer’s own prompt (#1689)', () => {
  for (const commits of [false, true]) {
    it(`says a brewer may use another kind its prompt names, ${commits ? 'with' : 'without'} a commit rule`, () => {
      assert.match(
        outDocContract('brew.md', commits).replace(/\s+/g, ' '),
        /"divergence" \(the plan does not match reality\) or another kind your prompt names:/,
      );
    });
  }
});
