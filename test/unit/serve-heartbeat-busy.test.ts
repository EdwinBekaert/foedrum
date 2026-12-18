// The heartbeat timer's write over a busy database (#1753), through runServe: it is lost for the next
// pause to write again, and says no busy line, which the loop's own writes say once.
// serve's shell of serve.test.ts over a virtual clock, where the cleanup of the ended batch takes
// as long as the test says.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { HEARTBEAT_MS } from '../../src/cli/serve-seen.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { virtualTimeline } from '../helpers/virtual-timeline.ts';

/** What node:sqlite throws when another connection holds the write lock: SQLITE_BUSY in `errcode`. */
const busy = (): Error => Object.assign(new Error('database is locked'), { errcode: 5 });

describe('runServe: the heartbeat timer over a busy database (#1753)', () => {
  const f = serveFixture();

  it('says no busy line when its own write finds the database busy, and writes at the next pause', async () => {
    const inner = f.store;
    let armed = false;
    let pauses = 0;
    let pausesAtBusy = -1;
    f.store = {
      ...inner,
      withTransaction: (run) =>
        inner.withTransaction((tx) =>
          run({
            ...tx,
            putServeSeen: (at) => {
              if (armed) {
                armed = false;
                pausesAtBusy = pauses;
                throw busy();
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
        armed = slow;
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
    assert.notEqual(pausesAtBusy, -1, 'the timer’s write ran and found the database busy');
    assert.ok(pauses > pausesAtBusy, 'the timer asked for another pause after it');
    assert.deepStrictEqual(
      f.lines.filter((line) => /busy/i.test(line)),
      [],
    );
  });
});
