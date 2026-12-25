// Loaded through scripts/test-cpu-time.ts. A shard of npm run check is one process for many test
// files, and node's reporters print nothing more once it exits: a test, or code it left running,
// that ends the process takes every later file along with no test named. So the exit names it
// (docs/design/testing/unit.md).

// The parts of node:test's context that name a test.
export interface StartedTest {
  filePath?: string | undefined;
  fullName: string;
}

// What nameLastTest needs from node and node:test; injected, so tests pass fakes.
export interface ShardEndOptions {
  // node's own options of this process.
  execArgv: readonly string[];
  // Test files are named relative to this directory.
  cwd: string;
  // node:test's beforeEach: registers a hook that runs before every test of every file.
  beforeEach: (hook: (test: StartedTest) => void) => void;
  // node:test's after: registers a hook that runs after the last file's tests.
  after: (hook: () => void) => void;
  // Registers a listener of the process's exit, given its exit code.
  onExit: (listener: (code: number) => void) => void;
  // Writes to standard error before it returns: nothing asynchronous runs at the exit, and a test
  // may have replaced process.stderr's write.
  writeError: (text: string) => void;
  // Marks the run as failed.
  fail: () => void;
}

export const nameLastTest = (_options: ShardEndOptions): void => {
  throw new Error('not implemented');
};
