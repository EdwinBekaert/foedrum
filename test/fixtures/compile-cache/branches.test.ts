// Reaches part of branches.ts, for the coverage comparison in
// test/integration/compile-cache.test.ts.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parity, sign } from './branches.ts';

test('sign and parity', () => {
  assert.equal(sign(3), 'positive');
  assert.equal(parity(4), 'even');
});
