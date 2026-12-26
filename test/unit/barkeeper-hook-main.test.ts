// The hook's program, run and only imported, as the package's check imports every emitted module.
// Each runs in a worker thread, so no process starts, and with this process's environment, so
// that its lines count as run.

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';
import { describe, it } from 'node:test';
import { Worker, type WorkerOptions } from 'node:worker_threads';

const PROGRAM = new URL('../../src/brewers/barkeeper-hook-main.ts', import.meta.url);

/**
 * How a thread ends that runs `code` with `input` on its stdin. With no `input` the stdin ends
 * with no chunk: an empty one that the thread never reads would keep it from ending.
 */
const run = async (
  code: string | URL,
  { input, ...options }: WorkerOptions & { input?: string },
) => {
  const worker = new Worker(code, {
    ...options,
    execArgv: [],
    stdin: true,
    stdout: true,
    stderr: true,
  });
  worker.stdin?.end(input);
  const [[exitCode], stdout, stderr] = await Promise.all([
    once(worker, 'exit'),
    text(worker.stdout),
    text(worker.stderr),
  ]);
  return [exitCode, stdout, stderr];
};

describe("the hook's program", () => {
  it('refuses ls when it is run', async () => {
    const [exitCode, , stderr] = await run(PROGRAM, { input: '{"tool_input":{"command":"ls"}}' });
    assert.equal(exitCode, 2, String(stderr));
    assert.match(String(stderr), /one plain foedrum command/);
  });

  it('writes no refusal and ends with exit code 0 when another module imports it', async () => {
    // The input is over at once: a program that ran the hook would refuse it.
    const imports = `import(${JSON.stringify(PROGRAM.href)}).then(() => process.stdout.write('imported'))`;
    assert.deepEqual(await run(imports, { eval: true }), [0, 'imported', '']);
  });
});
