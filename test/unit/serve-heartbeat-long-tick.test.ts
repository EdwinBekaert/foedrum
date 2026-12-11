// The heartbeat `foedrum status` reads to tell a serve that runs from none is renewed while a long
// tick runs (#1753, ADR 1376), through runServe. serve's shell of serve.test.ts over a virtual clock,
// where the cleanup of the ended batch takes as long as the test says; the shell's `timer` is the
// wait of the timers beside the loop, apart from `wait`, the pause between ticks.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { notRunningLine } from '../../src/cli/serve-seen.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { virtualTimeline } from '../helpers/virtual-timeline.ts';

describe('runServe: the heartbeat during a tick that takes long (#1753)', () => {
  const f = serveFixture();

  /**
   * What `foedrum status` says of serve, read as it reads the heartbeat, when the cleanup of the
   * batch that went on tap ends after `lagMs`.
   */
  const saidWhenCleanupEnds = async (lagMs: number): Promise<(string | undefined)[]> => {
    const timeline = virtualTimeline(t0, 600_000);
    const said: (string | undefined)[] = [];
    let slow = true;
    const shell = f.shell({
      clock: timeline.clock,
      wait: timeline.wait,
      timer: timeline.wait,
      signal: timeline.controller.signal,
      worktrees: async () => ({
        ...fakeWorktrees({ root: join(f.dir.path, 'acme.web', 'attempts') }),
        clean: async () => {
          // The first cleanup is the sweep at the start; the one that counts is the ended batch's.
          if (slow && f.types().includes('batch.on_tap')) {
            slow = false;
            await timeline.lag(lagMs);
            said.push(notRunningLine(f.store.serveSeen(), timeline.clock()));
          }
          return { done: ['removed worktree 12-1/brew/1'], kept: [], failed: [] };
        },
      }),
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    return said;
  };

  it('keeps the heartbeat fresh while one tick runs past the 120 s it counts for', async () => {
    assert.deepStrictEqual(await saidWhenCleanupEnds(150_000), [undefined], f.lines.join('\n'));
  });

  it('leaves the heartbeat fresh for a tick that takes 30 s: regression test', async () => {
    assert.deepStrictEqual(await saidWhenCleanupEnds(30_000), [undefined], f.lines.join('\n'));
  });
});
