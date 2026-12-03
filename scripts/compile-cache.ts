// Turns on Node's compile cache in a test process that collects no coverage (#1355, ADR 0521), so
// the modules it loads are stripped and compiled once per checkout instead of once per process.
// The folder is .foedrum/compile-cache, outside the per-run .foedrum/tmp/tests folder that
// scripts/with-checkout-tmp.ts removes; git ignores it, and a checkout without it starts cold.

import { enableCompileCache } from 'node:module';
import { join } from 'node:path';

// Where the cache lives in this checkout.
export const COMPILE_CACHE = join(import.meta.dirname, '..', '.foedrum', 'compile-cache');

export interface CompileCacheOptions {
  env: NodeJS.ProcessEnv;
  // module.enableCompileCache; injected, so tests pass a fake.
  enable: (directory: string) => unknown;
}

// A process that collects coverage (NODE_V8_COVERAGE set, as node --test's
// --experimental-test-coverage sets it in the runner and in every test process) keeps the cache
// off: V8 reports fewer branches in code it reads back from the cache, which would change the
// coverage report and its thresholds (ADR 0521).
export const useCompileCache = ({ env, enable }: CompileCacheOptions): void => {
  if (env.NODE_V8_COVERAGE !== undefined && env.NODE_V8_COVERAGE !== '') return;
  enable(COMPILE_CACHE);
};

// This process, through node:module. A folder that cannot be made leaves the cache off, and the
// process loads its modules as without it.
export const useOwnCompileCache = (env: NodeJS.ProcessEnv): void =>
  useCompileCache({ env, enable: enableCompileCache });
