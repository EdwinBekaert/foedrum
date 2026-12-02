// A wind-down a person types while serve is still starting (#1239, ADR 0472): serve holds its lock
// from the start, so it is this serve's, not one a serve that ended another way left over. An
// in-memory store and a fake GitHub; no process starts (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { windDownCommand, windDownStarted } from '../helpers/wind-down.ts';

describe('runServe', () => {
  const f = serveFixture();

  describe('a wind-down typed while serve starts (#1239)', () => {
    it('is not ended as left over: serve stops itself once nothing brews', async () => {
      // A store with no order in it, which serve closes without finalizing it, so the test reads it.
      f.store = { ...openSqliteEventStore(':memory:'), close: () => {} };
      const typed = createCommandLog({ store: f.store, recipes: f.setup.recipes });
      const ran = await runServe(
        f.setup,
        f.shell({
          // The long part of the start, after the lock is held: a person's command lands here.
          worktrees: async () => {
            const decision = typed.issue(windDownCommand({ by: 'ann' }), t0);
            assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
            return fakeWorktrees({ root: f.dir.path });
          },
          wait: async () => {
            if (f.calls.length > 40) f.controller.abort();
          },
        }),
      );
      assert.equal(ran, 0, f.lines.join('\n'));
      assert.equal(f.lines.at(-1), 'foedrum serve: stopped: nothing brews, as the wind-down asked');
      assert.deepStrictEqual(
        f.types().filter((type) => type.startsWith('wind_down')),
        ['wind_down.started', 'wind_down.ended'],
      );
    });

    it('is not ended as left over while the state branch starts either', async () => {
      f.store = { ...openSqliteEventStore(':memory:'), close: () => {} };
      const typed = createCommandLog({ store: f.store, recipes: f.setup.recipes });
      const ran = await runServe(
        f.setup,
        f.shell({
          // The fetch of the state branch, after the lock is held: a person's command lands here.
          stateBranch: () => ({
            start: async () => {
              const decision = typed.issue(windDownCommand({ by: 'ann' }), t0);
              assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
              return { decision: 'ready' };
            },
            flush: async () => ({ kind: 'unchanged' }),
          }),
          wait: async () => {
            if (f.calls.length > 40) f.controller.abort();
          },
        }),
      );
      assert.equal(ran, 0, f.lines.join('\n'));
      assert.equal(f.lines.at(-1), 'foedrum serve: stopped: nothing brews, as the wind-down asked');
      assert.deepStrictEqual(
        f.types().filter((type) => type.startsWith('wind_down')),
        ['wind_down.started', 'wind_down.ended'],
      );
    });
  });

  describe('a wind-down the state branch brings in (#1239)', () => {
    it('is left over: ended at the start, so serve takes orders and does not stop itself', async () => {
      f.store = { ...openSqliteEventStore(':memory:'), close: () => {} };
      const store = f.store;
      let ticks = 0;
      const ran = await runServe(
        f.setup,
        f.shell({
          // The catch-up of an empty store from the branch, which a serve that ended another way left.
          stateBranch: () => ({
            start: async () => {
              store.restore([{ id: 1, event: windDownStarted({ by: 'ann' }) }], 'b'.repeat(40));
              return { decision: 'restore' };
            },
            flush: async () => ({ kind: 'unchanged' }),
          }),
          // Serve is let go by Ctrl+C after a few ticks: it ends no sooner by itself.
          wait: async () => {
            ticks += 1;
            if (ticks > 5) f.controller.abort();
          },
        }),
      );
      assert.equal(ran, 0, f.lines.join('\n'));
      assert.equal(f.lines.at(-1), 'foedrum serve: stopped');
      assert.deepStrictEqual(
        f.types().filter((type) => type.startsWith('wind_down')),
        ['wind_down.started', 'wind_down.ended'],
      );
    });
  });
});
