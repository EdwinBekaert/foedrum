// What npm test's preload sets in the process that loads it: the compile cache, the process starts,
// the CPU time report and what a shard says when it ends early. Through testProcessPreload with node's functions faked, and through the
// preload itself for what it passes on.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Worker } from 'node:worker_threads';
import { COMPILE_CACHE } from '../../scripts/compile-cache.ts';
import { PROCESS_STARTS } from '../../scripts/refuse-process-starts.ts';
import type { StartedTest } from '../../scripts/shard-end.ts';
import { testProcessPreload } from '../../scripts/test-preloads.ts';

const IN_TEST_PROCESS = { NODE_TEST_CONTEXT: 'child-v8' };
const COVERAGE = { NODE_V8_COVERAGE: 'coverage' };
const IN_SHARD = ['--experimental-test-isolation=none'];
const CHECKOUT = join(import.meta.dirname, 'checkout');

// A process with node's functions faked; records what the preload set.
const fakeProcess = (env: NodeJS.ProcessEnv, execArgv: string[] = []) => {
  const caches: string[] = [];
  const hooks: ((context: { diagnostic: (message: string) => void }) => void)[] = [];
  const childProcess: Record<string, unknown> = Object.fromEntries(
    PROCESS_STARTS.map((name) => [name, () => name]),
  );
  let synced = 0;
  const starts: ((test: StartedTest) => void)[] = [];
  const drains: (() => void)[] = [];
  const exits: ((code: number) => void)[] = [];
  const errors: string[] = [];
  let failed = 0;
  const options = {
    env,
    execArgv,
    cwd: CHECKOUT,
    beforeEach: (hook: (typeof starts)[number]) => starts.push(hook),
    onBeforeExit: (listener: (typeof drains)[number]) => drains.push(listener),
    onExit: (listener: (typeof exits)[number]) => exits.push(listener),
    writeError: (text: string) => errors.push(text),
    fail: () => {
      failed += 1;
    },
    enableCompileCache: (directory: string) => caches.push(directory),
    childProcess,
    syncBuiltinESMExports: () => {
      synced += 1;
    },
    after: (hook: (typeof hooks)[number]) => hooks.push(hook),
    cpuUsage: () => ({ user: 1500, system: 500 }),
  };
  return {
    options,
    caches,
    hooks,
    childProcess,
    errors,
    synced: () => synced,
    failed: () => failed,
    startTest: (file: string, fullName: string) => {
      for (const hook of starts) hook({ filePath: join(CHECKOUT, 'test', 'unit', file), fullName });
    },
    endTests: () => {
      for (const hook of hooks) hook({ diagnostic: () => {} });
    },
    // Nothing is left to run: node emits beforeExit, which process.exit skips.
    drain: () => {
      for (const listener of drains) listener();
    },
    exit: (code: number) => {
      for (const listener of exits) listener(code);
    },
  };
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
    const { options, childProcess } = fakeProcess({}, IN_SHARD);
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

describe('testProcessPreload, the end of a shard', () => {
  it('a shard that exits during a test names the file and the test', () => {
    const shard = fakeProcess({}, IN_SHARD);
    testProcessPreload(shard.options);
    shard.startTest('a.test.ts', 'adds > two numbers');
    shard.startTest('b.test.ts', 'compare > brews a run');
    shard.exit(1);
    assert.deepEqual(shard.errors, [
      'the shard ended with exit code 1 before it was done; the last test that started: test/unit/b.test.ts: compare > brews a run\n',
    ]);
  });

  it('fails a shard that exits with code 0 before its tests are done', () => {
    const shard = fakeProcess({}, IN_SHARD);
    testProcessPreload(shard.options);
    shard.startTest('a.test.ts', 'adds');
    shard.exit(0);
    assert.equal(shard.failed(), 1);
  });

  it('names the last test and fails a shard that code left running ends with code 0 after its tests', () => {
    const shard = fakeProcess({}, IN_SHARD);
    testProcessPreload(shard.options);
    shard.startTest('a.test.ts', 'adds');
    shard.endTests();
    shard.exit(0);
    assert.deepEqual(
      [shard.errors, shard.failed()],
      [
        [
          'the shard ended with exit code 0 before it was done; the last test that started: test/unit/a.test.ts: adds\n',
        ],
        1,
      ],
    );
  });

  it('says that no test had started when a shard exits while it loads its files', () => {
    const shard = fakeProcess({}, IN_SHARD);
    testProcessPreload(shard.options);
    shard.exit(1);
    assert.deepEqual(shard.errors, [
      'the shard ended with exit code 1 before it was done; no test had started\n',
    ]);
  });

  it('says nothing and fails nothing when a shard exits after its tests: regression test', () => {
    const shard = fakeProcess({}, IN_SHARD);
    testProcessPreload(shard.options);
    shard.startTest('a.test.ts', 'adds');
    shard.endTests();
    shard.drain();
    shard.exit(1);
    assert.deepEqual([shard.errors, shard.failed()], [[], 0]);
  });

  it('says nothing in a process of one file, whose runner names it: regression test', () => {
    const file = fakeProcess(IN_TEST_PROCESS);
    testProcessPreload(file.options);
    file.startTest('a.test.ts', 'adds');
    file.exit(1);
    assert.deepEqual([file.errors, file.failed()], [[], 0]);
  });
});

// Loads the preload in a worker thread made to look like a shard, so no process starts and this
// process keeps its own functions. The worker keeps node:test's after hooks and runs them itself,
// so its exit code is only what the preload set. No test starts in it.
const SHARD = `
  const { syncBuiltinESMExports } = require('node:module');
  const { parentPort, workerData } = require('node:worker_threads');
  const test = require('node:test');
  const hooks = [];
  test.after = (hook) => hooks.push(hook);
  test.beforeEach = () => {};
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

// Loads the preload as SHARD does, starts one test of `file` and exits with code 0, or lets the
// worker end by itself. What the preload writes to a file descriptor goes to the parent.
const SHARD_END = `
  const fs = require('node:fs');
  const { syncBuiltinESMExports } = require('node:module');
  const { parentPort, workerData } = require('node:worker_threads');
  const test = require('node:test');
  let start;
  test.after = () => {};
  test.beforeEach = (hook) => {
    start = hook;
  };
  fs.writeSync = (fd, text) => parentPort.postMessage({ fd, text });
  syncBuiltinESMExports();
  process.execArgv.push('--experimental-test-isolation=none');
  import(workerData.preload).then(() => {
    start({ filePath: workerData.file, fullName: 'adds' });
    if (workerData.exits) process.exit(0);
  });
`;

const shardEnd = (exits: boolean): Promise<{ code: number; written: unknown[] }> => {
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const worker = new Worker(SHARD_END, {
    eval: true,
    execArgv: [],
    env,
    workerData: {
      preload: new URL('../../scripts/test-cpu-time.ts', import.meta.url).href,
      file: join(process.cwd(), 'test', 'unit', 'a.test.ts'),
      exits,
    },
  });
  const written: unknown[] = [];
  return new Promise((done, failed) => {
    worker
      .on('message', (message) => written.push(message))
      .once('exit', (code) => done({ code, written }))
      .once('error', failed);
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

  it('writes the last test to standard error and fails when the shard exits with code 0', async () => {
    assert.deepEqual(await shardEnd(true), {
      code: 1,
      written: [
        {
          fd: 2,
          text: 'the shard ended with exit code 0 before it was done; the last test that started: test/unit/a.test.ts: adds\n',
        },
      ],
    });
  });

  it('writes nothing and passes when nothing is left to run', async () => {
    assert.deepEqual(await shardEnd(false), { code: 0, written: [] });
  });
});
