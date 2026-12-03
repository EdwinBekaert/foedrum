// Loaded with --import by npm test, in the runner and in every test process it starts: each test
// process reports its CPU time for the budget reporter (scripts/test-budget-reporter.ts, ADR 0036)
// and refuses to start processes (scripts/refuse-process-starts.ts, ADR 0021 and 0038). Outside CI
// the runner and the test processes run below normal priority (scripts/below-normal-priority.ts).
// A process that collects no coverage runs with Node's compile cache (scripts/compile-cache.ts,
// ADR 0521).

import { createRequire, syncBuiltinESMExports } from 'node:module';
import { after } from 'node:test';
import { lowerOwnPriority } from './below-normal-priority.ts';
import { useOwnCompileCache } from './compile-cache.ts';
import { refuseProcessStarts } from './refuse-process-starts.ts';
import { recordCpuTime } from './test-budget-reporter.ts';

lowerOwnPriority(process.env);
useOwnCompileCache(process.env);

recordCpuTime({ env: process.env, after, cpuUsage: () => process.cpuUsage() });
refuseProcessStarts({
  env: process.env,
  // The module object itself, as require() returns it; an import gives only its ES module wrapper.
  childProcess: createRequire(import.meta.url)('node:child_process'),
  syncBuiltinESMExports,
  after,
});
