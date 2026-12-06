// What the two test preloads do to the process that loads them, with node's functions injected,
// so a unit test runs them on fakes. scripts/lower-priority.ts and scripts/test-cpu-time.ts only
// call these with the real ones.

import { lowerPriority, type PriorityOptions } from './below-normal-priority.ts';
import { useCompileCache } from './compile-cache.ts';
import { type RefuseOptions, refuseProcessStarts } from './refuse-process-starts.ts';
import { type CpuTimeOptions, recordCpuTime } from './test-budget-reporter.ts';

export interface PriorityPreloadOptions extends PriorityOptions {
  // module.enableCompileCache.
  enableCompileCache: (directory: string) => unknown;
}

// scripts/lower-priority.ts, loaded by npm run test:integration and the coverage runs of
// /brew-review: below normal priority outside CI, and Node's compile cache without coverage.
export const priorityPreload = (options: PriorityPreloadOptions): void => {
  lowerPriority(options);
  useCompileCache({ env: options.env, enable: options.enableCompileCache });
};

export type TestProcessPreloadOptions = PriorityPreloadOptions &
  Omit<RefuseOptions, 'after'> &
  Omit<CpuTimeOptions, 'after'> & {
    // node:test's after, for both the CPU time report and the refusal's check.
    after: CpuTimeOptions['after'] & RefuseOptions['after'];
  };

// scripts/test-cpu-time.ts, npm test's preload: what scripts/lower-priority.ts does, and each test
// process reports its CPU time and refuses process starts.
export const testProcessPreload = (options: TestProcessPreloadOptions): void => {
  priorityPreload(options);
  recordCpuTime(options);
  refuseProcessStarts(options);
};
