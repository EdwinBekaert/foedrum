// The hook's program imported and not run, as the package's check imports every emitted module.
// The import runs in a worker thread, so no process starts.

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';
import { describe, it } from 'node:test';
import { Worker } from 'node:worker_threads';

const PROGRAM = new URL('../../src/brewers/barkeeper-hook-main.ts', import.meta.url).href;

describe("the hook's program", () => {
  it('writes no refusal and ends with exit code 0 when another module imports it', async () => {
    const worker = new Worker(
      `import(${JSON.stringify(PROGRAM)}).then(() => process.stdout.write('imported'))`,
      { eval: true, stdin: true, stdout: true, stderr: true },
    );
    // An input that is over at once: a program that ran the hook would refuse it.
    worker.stdin?.end();
    const [[exitCode], stdout, stderr] = await Promise.all([
      once(worker, 'exit'),
      text(worker.stdout),
      text(worker.stderr),
    ]);
    assert.deepEqual([exitCode, stdout, stderr], [0, 'imported', '']);
  });
});
