// useCompileCache with module.enableCompileCache injected; test/integration/compile-cache.test.ts
// checks it in the real test processes and that it leaves node's coverage as it was.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { COMPILE_CACHE, useCompileCache } from '../../scripts/compile-cache.ts';

// Runs useCompileCache with `env` and returns the folders it enabled the cache in.
const enabled = (env: NodeJS.ProcessEnv): string[] => {
  const folders: string[] = [];
  useCompileCache({ env, enable: (directory) => folders.push(directory) });
  return folders;
};

describe('useCompileCache', () => {
  it("enables the cache in the checkout's .foedrum/compile-cache when no coverage is collected", () => {
    assert.deepEqual(enabled({}), [COMPILE_CACHE]);
    assert.equal(COMPILE_CACHE, join(import.meta.dirname, '..', '..', '.foedrum', 'compile-cache'));
  });

  it('leaves the cache off in a process that collects coverage', () => {
    assert.deepEqual(enabled({ NODE_V8_COVERAGE: join('coverage', 'node-coverage-1') }), []);
  });

  it('treats an empty NODE_V8_COVERAGE as no coverage', () => {
    assert.deepEqual(enabled({ NODE_V8_COVERAGE: '' }), [COMPILE_CACHE]);
  });
});
