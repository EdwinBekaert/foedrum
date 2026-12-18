// The timer that renews serve's heartbeat beside its loop (#1753), through runServe: how often it
// asks for a pause, and that a write of it that fails ends no serve. serve's shell of serve.test.ts
// over a virtual clock, where the cleanup of the ended batch takes as long as the test says.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { HEARTBEAT_MS } from '../../src/cli/serve-seen.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { virtualTimeline } from '../helpers/virtual-timeline.ts';

describe('runServe: the heartbeat timer beside the loop (#1753)', () => {
  const f = serveFixture();

  /** Serves the fixture's batch, whose cleanup takes `lagMs`; each pause the timer asked for. */
  const served = async (lagMs: number): Promise<number[]> => {
    const timeline = virtualTimeline(t0, 600_000);
    const asked: number[] = [];
    let slow = true;
    const shell = f.shell({
      clock: timeline.clock,
      wait: timeline.wait,
      timer: (ms, signal) => {
        // The timer of the command lines (#1939) asks for pauses of its own beside the heartbeat's.
        if (ms < HEARTBEAT_MS) return timeline.wait(ms, signal);
        asked.push(ms);
        return timeline.wait(ms, signal);
      },
      signal: timeline.controller.signal,
      worktrees: async () => ({
        ...fakeWorktrees({ root: join(f.dir.path, 'acme.web', 'attempts') }),
        clean: async () => {
          if (slow && f.types().includes('batch.on_tap')) {
            slow = false;
            await timeline.lag(lagMs);
          }
          return { done: ['removed worktree 12-1/brew/1'], kept: [], failed: [] };
        },
      }),
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    return asked;
  };

  it('asks for a pause of the heartbeat interval each time, which is shorter than a heartbeat counts for', async () => {
    const asked = await served(90_000);
    assert.ok(asked.length > 1, 'it renews the heartbeat again after each pause');
    assert.deepStrictEqual([...new Set(asked)], [HEARTBEAT_MS]);
    assert.equal(HEARTBEAT_MS, 30_000);
  });

  it('goes on when its own write of the heartbeat fails', async () => {
    const inner = f.store;
    let failing = false;
    let pauses = 0;
    let pausesAtFailure = -1;
    f.store = {
      ...inner,
      withTransaction: (run) =>
        inner.withTransaction((tx) =>
          run({
            ...tx,
            putServeSeen: (at) => {
              if (failing) {
                failing = false;
                pausesAtFailure = pauses;
                throw new Error('the disk is full');
              }
              tx.putServeSeen(at);
            },
          }),
        ),
    };
    const timeline = virtualTimeline(t0, 600_000);
    let slow = true;
    const shell = f.shell({
      clock: timeline.clock,
      wait: timeline.wait,
      // The pause that ends in the timer's write: the next write is its own.
      timer: async (ms, signal) => {
        // The timer of the command lines (#1939) asks for pauses of its own beside the heartbeat's.
        if (ms < HEARTBEAT_MS) return timeline.wait(ms, signal);
        pauses += 1;
        await timeline.wait(ms, signal);
        failing = slow;
      },
      signal: timeline.controller.signal,
      worktrees: async () => ({
        ...fakeWorktrees({ root: join(f.dir.path, 'acme.web', 'attempts') }),
        clean: async () => {
          if (slow && f.types().includes('batch.on_tap')) {
            await timeline.lag(60_000);
            slow = false;
          }
          return { done: ['removed worktree 12-1/brew/1'], kept: [], failed: [] };
        },
      }),
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    assert.notEqual(pausesAtFailure, -1, 'the timer’s write ran and failed');
    assert.ok(pauses > pausesAtFailure, 'the timer asked for another pause after the failure');
    assert.equal(slow, false, 'the cleanup ended');
  });
});
