// What npm test's preload sets in the process that loads it: the compile cache, the process starts
// and the CPU time report. Through testProcessPreload with node's functions faked, and through the
// preload itself for what it passes on.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Worker } from 'node:worker_threads';
import { COMPILE_CACHE } from '../../scripts/compile-cache.ts';
import { PROCESS_STARTS } from '../../scripts/refuse-process-starts.ts';
import { testProcessPreload } from '../../scripts/test-preloads.ts';

const IN_TEST_PROCESS = { NODE_TEST_CONTEXT: 'child-v8' };
const COVERAGE = { NODE_V8_COVERAGE: 'coverage' };

// A process with node's functions faked; records what the preload set.
const fakeProcess = (env: NodeJS.ProcessEnv, execArgv: string[] = []) => {
  const caches: string[] = [];
  const hooks: ((context: { diagnostic: (message: string) => void }) => void)[] = [];
  const childProcess: Record<string, unknown> = Object.fromEntries(
    PROCESS_STARTS.map((name) => [name, () => name]),
  );
  let synced = 0;
  const options = {
    env,
    execArgv,
    fail: () => {},
    enableCompileCache: (directory: string) => caches.push(directory),
    childProcess,
    syncBuiltinESMExports: () => {
      synced += 1;
    },
    after: (hook: (typeof hooks)[number]) => hooks.push(hook),
    cpuUsage: () => ({ user: 1500, system: 500 }),
  };
  return { options, caches, hooks, childProcess, synced: () => synced };
};

describe('testProcessPreload', () => {
  it('turns the compile cache on without coverage', () => {
    const { options, caches } = fakeProcess({});
    testProcessPreload(options);
    assert.deepEqual(caches, [COMPILE_CACHE]);
  });

  it('leaves the cache off with coverage', () => {
    const { options, caches } = fakeProcess(COVERAGE);
    testProcessPreload(options);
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

  it('makes every process start throw in a shard, which has no test process of its own (#1715)', () => {
    const { options, childProcess } = fakeProcess({}, ['--experimental-test-isolation=none']);
    testProcessPreload(options);
    for (const name of PROCESS_STARTS) {
      assert.throws(() => (childProcess[name] as () => unknown)(), /ADR 0021/);
    }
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

// Loads the preload in a worker thread made to look like a shard, so no process starts and this
// process keeps its own functions. The worker keeps node:test's after hooks and runs them itself,
// so its exit code is only what the preload set.
const SHARD = `
  const { syncBuiltinESMExports } = require('node:module');
  const { parentPort, workerData } = require('node:worker_threads');
  const test = require('node:test');
  const hooks = [];
  test.after = (hook) => hooks.push(hook);
  syncBuiltinESMExports();
  process.execArgv.push('--experimental-test-isolation=none');
  (async () => {
    await import(workerData);
    let refusal = '';
    // Without a command, node's own spawn throws too, and starts nothing.
    try {
      require('node:child_process').spawn();
    } catch (error) {
      refusal = error.message;
    }
    for (const hook of hooks) {
      try {
        hook({ diagnostic: () => {} });
      } catch {}
    }
    parentPort.postMessage({ refusal, exitCode: process.exitCode ?? 0 });
    process.exitCode = 0;
  })();
`;

const inShard = (): Promise<{ refusal: string; exitCode: number }> => {
  // The runner sets NODE_TEST_CONTEXT in the processes it starts; a shard has none.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const worker = new Worker(SHARD, {
    eval: true,
    execArgv: [],
    env,
    workerData: new URL('../../scripts/test-cpu-time.ts', import.meta.url).href,
  });
  return new Promise((done, failed) => {
    worker.once('message', done).once('error', failed);
  });
};

describe('scripts/test-cpu-time.ts, loaded in a shard', () => {
  it('makes a process start throw', async () => {
    const { refusal } = await inShard();
    assert.match(refusal, /ADR 0021/);
  });

  it('ends the shard with exit code 1 after a refused process start', async () => {
    const { exitCode } = await inShard();
    assert.equal(exitCode, 1);
  });
});
