// Loaded with --import by npm test, in the runner and in every test process it starts: each test
// process reports its CPU time for the budget reporter (scripts/test-budget-reporter.ts) and
// refuses to start processes (scripts/refuse-process-starts.ts). A process that collects no
// coverage runs with Node's compile cache (scripts/compile-cache.ts). What it does is
// testProcessPreload in scripts/test-preloads.ts; this file passes it node's functions.

import { writeSync } from 'node:fs';
import { createRequire, enableCompileCache, syncBuiltinESMExports } from 'node:module';
import { after, beforeEach } from 'node:test';
import type { StartedTest } from './shard-end.ts';
import { testProcessPreload } from './test-preloads.ts';

testProcessPreload({
  env: process.env,
  enableCompileCache,
  // The module object itself, as require() returns it; an import gives only its ES module wrapper.
  childProcess: createRequire(import.meta.url)('node:child_process'),
  syncBuiltinESMExports,
  after,
  execArgv: process.execArgv,
  fail: () => {
    process.exitCode = 1;
  },
  cpuUsage: () => process.cpuUsage(),
  cwd: process.cwd(),
  // A hook gets the context of the test it runs before, or a suite's, which has no file path.
  beforeEach: (hook) => beforeEach((test) => hook(test as StartedTest)),
  onExit: (listener) => process.on('exit', listener),
  writeError: (text) => writeSync(2, text),
});
