// node:test's spec reporter without the CPU time diagnostics that each test process sends for the
// budget reporter (scripts/test-cpu-time.ts), which would add a line per test file, and without
// the coverage report of a run whose coverage npm run check merges.

import { compose } from 'node:stream';
import { spec } from 'node:test/reporters';
import { type TestEvent, withoutCpuTimes, withoutMergedCoverage } from './test-budget-reporter.ts';

export default async function* (source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  yield* compose(withoutMergedCoverage(withoutCpuTimes(source), process.execArgv), new spec());
}
