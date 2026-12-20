import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PROCESS_STARTS, refuseProcessStarts } from '../../scripts/refuse-process-starts.ts';

const IN_TEST_PROCESS = { NODE_TEST_CONTEXT: 'child-v8' };

// A stand-in for node:child_process's module object: each function that starts a process returns
// its own name, and one export starts nothing.
const fakeChildProcess = (): Record<string, unknown> => ({
  ...Object.fromEntries(PROCESS_STARTS.map((name) => [name, () => name])),
  ChildProcess: 'class',
});

// Runs refuseProcessStarts on a fake module object and records what it did.
const refuse = (env: NodeJS.ProcessEnv, execArgv: string[] = []) => {
  const childProcess = fakeChildProcess();
  const synced: Record<string, unknown>[] = [];
  const hooks: (() => void)[] = [];
  let failures = 0;
  const options = {
    env,
    execArgv,
    childProcess,
    syncBuiltinESMExports: () => synced.push({ ...childProcess }),
    after: (hook: () => void) => hooks.push(hook),
    // Marks the run as failed.
    fail: () => {
      failures += 1;
    },
  };
  refuseProcessStarts(options);
  return { childProcess, synced, hooks, failures: () => failures };
};

// A shard of npm run check: node runs the test files in this one process, so no
// NODE_TEST_CONTEXT is set.
const SHARD = ['--test', '--experimental-test-isolation=none'];

const callOf = (childProcess: Record<string, unknown>, name: string) => () =>
  (childProcess[name] as (...args: unknown[]) => unknown)('git', ['status']);

describe('refuseProcessStarts', () => {
  it('changes nothing outside a test process, so the runner still starts the test files', () => {
    const { childProcess, synced, hooks } = refuse({});
    assert.deepEqual(
      PROCESS_STARTS.map((name) => callOf(childProcess, name)()),
      [...PROCESS_STARTS],
    );
    assert.equal(synced.length, 0);
    assert.equal(hooks.length, 0);
  });

  for (const name of PROCESS_STARTS) {
    it(`makes ${name} throw in a test process, naming ADR 0021 and a recording Spawner, not test/integration/`, () => {
      const { childProcess } = refuse(IN_TEST_PROCESS);
      assert.throws(callOf(childProcess, name), (error: Error) => {
        assert.match(error.message, new RegExp(`\\b${name}\\b`));
        assert.match(error.message, /ADR 0021/);
        assert.match(error.message, /recording Spawner.*recorded.*ADR 1673/);
        assert.doesNotMatch(error.message, /test\/integration\//);
        return true;
      });
    });
  }

  it('makes every process start throw in a shard, which runs its tests in its own process (#1715)', () => {
    const { childProcess, synced } = refuse({}, SHARD);
    for (const name of PROCESS_STARTS) {
      assert.throws(callOf(childProcess, name), /ADR 0021/);
    }
    assert.equal(synced.length, 1);
  });

  // In that process an after hook that only throws leaves node's exit code at 0.
  it('fails the run of a shard from the after hook when a refusal was caught (#1715)', () => {
    const { childProcess, hooks, failures } = refuse({}, SHARD);
    try {
      callOf(childProcess, 'spawn')();
    } catch {
      // Swallowed, as the process runner does with a start that throws.
    }
    assert.equal(hooks.length, 1);
    assert.throws(
      () => hooks[0]?.(),
      /^Error: this shard's test files made 1 process start.*ADR 0021/,
    );
    assert.equal(failures(), 1);
  });

  it('leaves the run of a shard passing when no process start was refused (#1715)', () => {
    const { hooks, failures } = refuse({}, SHARD);
    assert.equal(hooks.length, 1);
    assert.doesNotThrow(() => hooks[0]?.());
    assert.equal(failures(), 0);
  });

  it('leaves the exports that start nothing alone', () => {
    const { childProcess } = refuse(IN_TEST_PROCESS);
    assert.equal(childProcess.ChildProcess, 'class');
  });

  it('copies the throwing functions to the named exports once they are in place', () => {
    const { childProcess, synced } = refuse(IN_TEST_PROCESS);
    assert.equal(synced.length, 1);
    for (const name of PROCESS_STARTS) assert.equal(synced[0]?.[name], childProcess[name]);
  });

  it('registers an after hook that passes when no process start was refused', () => {
    const { hooks } = refuse(IN_TEST_PROCESS);
    assert.equal(hooks.length, 1);
    assert.doesNotThrow(() => hooks[0]?.());
  });

  it('fails the file from the after hook after a single caught refusal', () => {
    const { childProcess, hooks } = refuse(IN_TEST_PROCESS);
    try {
      callOf(childProcess, 'spawn')();
    } catch {
      // Swallowed, as the process runner does with a start that throws.
    }
    assert.throws(() => hooks[0]?.(), /this file made 1 process start, refused because .*ADR 0021/);
  });

  it('fails the file from the after hook when the code under test caught the refusal', () => {
    const { childProcess, hooks } = refuse(IN_TEST_PROCESS);
    let caught: Error | undefined;
    try {
      callOf(childProcess, 'spawn')();
    } catch (error) {
      caught = error as Error;
    }
    try {
      callOf(childProcess, 'execFileSync')();
    } catch {
      // Swallowed, as a runner that reports a start failure as a result does.
    }
    assert.throws(
      () => hooks[0]?.(),
      (error: Error) => {
        assert.match(error.message, /2 process starts/);
        assert.match(error.message, /ADR 0021/);
        assert.match(error.message, /recording Spawner.*recorded.*ADR 1673/);
        assert.doesNotMatch(error.message, /test\/integration\//);
        // The first refused call's stack, so the file and import that started it show.
        assert.ok(caught?.stack !== undefined && error.message.includes(caught.stack));
        return true;
      },
    );
  });
});
