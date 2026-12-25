// What npm test's preload does to the process that loads it, with node's functions injected, so a
// unit test runs it on fakes. scripts/test-cpu-time.ts only calls it with the real ones.

import { useCompileCache } from './compile-cache.ts';
import { type RefuseOptions, refuseProcessStarts } from './refuse-process-starts.ts';
import { nameLastTest, type ShardEndOptions } from './shard-end.ts';
import { type CpuTimeOptions, recordCpuTime } from './test-budget-reporter.ts';

export type TestProcessPreloadOptions = Omit<RefuseOptions, 'after'> &
  Omit<CpuTimeOptions, 'after'> &
  ShardEndOptions & {
    // module.enableCompileCache.
    enableCompileCache: (directory: string) => unknown;
    // node:test's after, for the CPU time report and the refusal's check.
    after: CpuTimeOptions['after'] & RefuseOptions['after'];
  };

// scripts/test-cpu-time.ts, npm test's preload: Node's compile cache without coverage, and each
// test process reports its CPU time and refuses process starts, and a shard that ends early names
// the test that started last.
export const testProcessPreload = (options: TestProcessPreloadOptions): void => {
  useCompileCache({ env: options.env, enable: options.enableCompileCache });
  recordCpuTime(options);
  refuseProcessStarts(options);
  nameLastTest(options);
};
