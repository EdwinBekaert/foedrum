// Loaded with --import by npm run test:integration and by the coverage runs of /brew-review, which
// cannot load npm test's preload (it refuses process starts): lowers the process's priority
// outside CI, and every process it starts inherits it (scripts/below-normal-priority.ts, #140);
// without coverage, it runs with Node's compile cache (scripts/compile-cache.ts, ADR 0521). What
// it does is priorityPreload in scripts/test-preloads.ts; this file passes it node's functions.

import { enableCompileCache } from 'node:module';
import { getPriority, setPriority } from 'node:os';
import { priorityPreload } from './test-preloads.ts';

priorityPreload({
  env: process.env,
  getPriority: () => getPriority(),
  setPriority: (value) => setPriority(value),
  enableCompileCache,
});
