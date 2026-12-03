// Reaches part of branches.ts and prints its compile cache folder, for the coverage comparison in
// test/integration/compile-cache.test.ts.

import assert from 'node:assert/strict';
import { getCompileCacheDir } from 'node:module';
import { test } from 'node:test';
import { parity, sign } from './branches.ts';

test('sign and parity', () => {
  assert.equal(sign(3), 'positive');
  assert.equal(parity(4), 'even');
  console.log(`compile cache: ${getCompileCacheDir() ?? 'off'}`);
});
