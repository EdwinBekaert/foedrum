// Turns on Node's compile cache in a test process that collects no coverage (#1355, ADR 0521), so
// the modules it loads are stripped and compiled once per checkout instead of once per process.
// The folder is .foedrum/compile-cache, outside the per-run .foedrum/tmp/tests folder that
// scripts/with-checkout-tmp.ts removes; git ignores it, and a checkout without it starts cold.

import { join } from 'node:path';

// Where the cache lives in this checkout.
export const COMPILE_CACHE = join(import.meta.dirname, '..', '.foedrum', 'compile-cache');

export interface CompileCacheOptions {
  env: NodeJS.ProcessEnv;
  // module.enableCompileCache; injected, so tests pass a fake.
  enable: (directory: string) => unknown;
}

export const useCompileCache = (_options: CompileCacheOptions): void => {
  throw new Error('not implemented');
};
