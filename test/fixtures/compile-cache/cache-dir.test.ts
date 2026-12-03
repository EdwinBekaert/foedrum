// Prints the folder of the compile cache this test process runs with, for
// test/integration/compile-cache.test.ts.

import { getCompileCacheDir } from 'node:module';
import { test } from 'node:test';

test('compile cache folder', () => {
  console.log(`compile cache: ${getCompileCacheDir() ?? 'off'}`);
});
