// Serve's tick goes on while the cleanup of an ended batch runs (#345), and serve's stop waits for
// that cleanup and says its line before the last one. The cleanup of the batch is held until serve
// is told to stop, or until a few hundred macrotasks passed, so a tick that waits for it ends the
// test with a number of waits of zero instead of hanging it. serve.test.ts's shell over fakes; no
// process starts and no timer runs.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { serveFixture } from '../helpers/serve-fixture.ts';

describe('runServe: the cleanup of an ended batch runs beside the tick (#345)', () => {
  const f = serveFixture();

  it('ticks on while it runs, and stops only once it is done, saying its line before the last', async () => {
    let cleaning = false;
    let finished = false;
    let waitsWhileCleaning = 0;
    let opened: 'stop' | 'fallback' | undefined;
    const base = f.shell();
    const shell = f.shell({
      wait: async (ms, signal) => {
        if (cleaning && !finished) waitsWhileCleaning++;
        await base.wait(ms, signal);
      },
      worktrees: async () => {
        const inner = fakeWorktrees({ root: join(f.dir.path, 'acme.web', 'attempts') });
        return {
          ...inner,
          // The cleanup of a batch; the one at serve's start covers every batch, and is not held.
          clean: async (claims, scope) => {
            if (scope?.batchId === undefined) return inner.clean(claims, scope);
            cleaning = true;
            for (let polls = 0; !f.controller.signal.aborted; polls++) {
              if (polls >= 300) {
                opened = 'fallback';
                break;
              }
              await new Promise((resolve) => setImmediate(resolve));
            }
            opened ??= 'stop';
            const report = await inner.clean(claims, scope);
            finished = true;
            return report;
          },
        };
      },
    });

    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));

    assert.ok(
      waitsWhileCleaning >= 1,
      `no tick went on while the cleanup ran: ${f.lines.join('\n')}`,
    );
    assert.equal(opened, 'stop', 'the cleanup ran until serve was told to stop');
    assert.equal(finished, true, 'serve returned before its cleanup was done');
    const cleanedAt = f.lines.findIndex((line) => line.includes('cleaned'));
    assert.ok(cleanedAt >= 0, f.lines.join('\n'));
    assert.equal(f.lines.at(-1), 'foedrum serve: stopped');
    assert.ok(cleanedAt < f.lines.length - 1, f.lines.join('\n'));
  });
});
