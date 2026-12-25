// Loaded through scripts/test-cpu-time.ts. A shard of npm run check is one process for many test
// files, and node's reporters print nothing more once it exits: a test, or code it left running,
// that ends the process takes every later file along with no test named. So the exit names it
// (docs/design/testing/unit.md).

import { relative, sep } from 'node:path';
import { SHARD_OPTION } from './refuse-process-starts.ts';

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

/**
 * In a shard, writes which test started last when the process exits before the last file's tests
 * are done, and fails the run, since a test may exit with code 0. The test that started last is the
 * one running, or one that ended and left code running. A process of one test file needs none of
 * this: its runner reports the file.
 */
export const nameLastTest = ({
  execArgv,
  cwd,
  beforeEach,
  after,
  onExit,
  writeError,
  fail,
}: ShardEndOptions): void => {
  if (!execArgv.includes(SHARD_OPTION)) return;
  let last: StartedTest | undefined;
  let done = false;
  beforeEach((test) => {
    last = test;
  });
  after(() => {
    done = true;
  });
  onExit((code) => {
    if (done) return;
    const which =
      last === undefined
        ? 'no test had started'
        : `the last test that started: ${relative(cwd, last.filePath ?? '')
            .split(sep)
            .join('/')}: ${last.fullName}`;
    writeError(`the shard ended with exit code ${code} before its tests were done; ${which}\n`);
    fail();
  });
};
