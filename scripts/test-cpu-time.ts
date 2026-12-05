// Loaded with --import by npm test, in the runner and in every test process it starts: each test
// process reports its CPU time for the budget reporter (scripts/test-budget-reporter.ts, ADR 0036)
// and refuses to start processes (scripts/refuse-process-starts.ts, ADR 0021 and 0038). Outside CI
// the runner and the test processes run below normal priority (scripts/below-normal-priority.ts).
// A process that collects no coverage runs with Node's compile cache (scripts/compile-cache.ts,
// ADR 0521). What it does is testProcessPreload in scripts/test-preloads.ts; this file passes it
// node's functions.

import { createRequire, enableCompileCache, syncBuiltinESMExports } from 'node:module';
import { getPriority, setPriority } from 'node:os';
import { after } from 'node:test';
import { testProcessPreload } from './test-preloads.ts';

testProcessPreload({
  env: process.env,
  getPriority: () => getPriority(),
  setPriority: (value) => setPriority(value),
  enableCompileCache,
  // The module object itself, as require() returns it; an import gives only its ES module wrapper.
  childProcess: createRequire(import.meta.url)('node:child_process'),
  syncBuiltinESMExports,
  after,
  cpuUsage: () => process.cpuUsage(),
});
