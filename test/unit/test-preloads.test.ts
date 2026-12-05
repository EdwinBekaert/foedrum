// What the two test preloads set in the process that loads them, through testProcessPreload and
// priorityPreload with node's functions faked: the priority, the compile cache, the process starts
// and the CPU time report.

import assert from 'node:assert/strict';
import { constants } from 'node:os';
import { describe, it } from 'node:test';
import { COMPILE_CACHE } from '../../scripts/compile-cache.ts';
import { PROCESS_STARTS } from '../../scripts/refuse-process-starts.ts';
import { priorityPreload, testProcessPreload } from '../../scripts/test-preloads.ts';

const { PRIORITY_BELOW_NORMAL, PRIORITY_NORMAL } = constants.priority;
const IN_TEST_PROCESS = { NODE_TEST_CONTEXT: 'child-v8' };
const COVERAGE = { NODE_V8_COVERAGE: 'coverage' };

// A process at normal priority, with node's functions faked; records what the preload set.
const fakeProcess = (env: NodeJS.ProcessEnv) => {
  const priorities: number[] = [];
  const caches: string[] = [];
  const hooks: ((context: { diagnostic: (message: string) => void }) => void)[] = [];
  const childProcess: Record<string, unknown> = Object.fromEntries(
    PROCESS_STARTS.map((name) => [name, () => name]),
  );
  let synced = 0;
  const options = {
    env,
    getPriority: () => PRIORITY_NORMAL,
    setPriority: (value: number) => priorities.push(value),
    enableCompileCache: (directory: string) => caches.push(directory),
    childProcess,
    syncBuiltinESMExports: () => {
      synced += 1;
    },
    after: (hook: (typeof hooks)[number]) => hooks.push(hook),
    cpuUsage: () => ({ user: 1500, system: 500 }),
  };
  return { options, priorities, caches, hooks, childProcess, synced: () => synced };
};

describe('priorityPreload', () => {
  it('lowers the process below normal and turns the compile cache on, outside CI and without coverage', () => {
    const { options, priorities, caches } = fakeProcess({});
    priorityPreload(options);
    assert.deepEqual(priorities, [PRIORITY_BELOW_NORMAL]);
    assert.deepEqual(caches, [COMPILE_CACHE]);
  });

  it('leaves the priority alone in CI and the cache off with coverage', () => {
    const { options, priorities, caches } = fakeProcess({ CI: 'true', ...COVERAGE });
    priorityPreload(options);
    assert.deepEqual(priorities, []);
    assert.deepEqual(caches, []);
  });
});

describe('testProcessPreload', () => {
  it('lowers the process and turns the compile cache on as priorityPreload does', () => {
    const { options, priorities, caches } = fakeProcess({});
    testProcessPreload(options);
    assert.deepEqual(priorities, [PRIORITY_BELOW_NORMAL]);
    assert.deepEqual(caches, [COMPILE_CACHE]);
  });

  it('leaves them in CI and with coverage', () => {
    const { options, priorities, caches } = fakeProcess({ CI: 'true', ...COVERAGE });
    testProcessPreload(options);
    assert.deepEqual(priorities, []);
    assert.deepEqual(caches, []);
  });

  it('makes every process start throw in a test process and reports its CPU time after the file', () => {
    const { options, hooks, childProcess, synced } = fakeProcess(IN_TEST_PROCESS);
    testProcessPreload(options);
    for (const name of PROCESS_STARTS) {
      assert.throws(() => (childProcess[name] as () => unknown)(), /ADR 0021/);
    }
    assert.equal(synced(), 1);
    // After the file: the CPU time's hook writes 1.5 + 0.5 ms, and the refusal's fails the file
    // for the starts above.
    const diagnostics: string[] = [];
    const failures: string[] = [];
    for (const hook of hooks) {
      try {
        hook({ diagnostic: (message) => diagnostics.push(message) });
      } catch (error) {
        failures.push((error as Error).message);
      }
    }
    assert.equal(diagnostics.length, 1);
    assert.match(diagnostics[0] ?? '', /CPU time ms: 2$/);
    assert.equal(failures.length, 1);
    assert.match(failures[0] ?? '', new RegExp(`made ${PROCESS_STARTS.length} process starts`));
  });

  it('leaves the process starts and registers nothing in the runner, which starts the test files', () => {
    const { options, hooks, childProcess, synced } = fakeProcess({});
    testProcessPreload(options);
    assert.deepEqual(
      PROCESS_STARTS.map((name) => (childProcess[name] as () => unknown)()),
      [...PROCESS_STARTS],
    );
    assert.equal(synced(), 0);
    assert.deepEqual(hooks, []);
  });
});
