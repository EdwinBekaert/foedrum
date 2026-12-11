// `foedrum serve` over a database that is busy as it starts (#1750): the writes of the state
// branch's start and of the driver's start wait for a command that holds the lock, saying so once,
// and a stop that ends the wait is the stop of the start.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { sqliteBusy } from '../helpers/sqlite-busy.ts';

const BUSY_LINE =
  'foedrum serve: the database is busy, another command holds its write lock; trying again';

describe('runServe over a store that is busy at its start (#1750)', () => {
  const f = serveFixture();
  const busyLines = (): string[] => f.lines.filter((line) => /busy|locked/i.test(line));
  const laneOf = (batchId: string) =>
    createCommandLog({ store: f.store, recipes: f.setup.recipes }).state().batches.get(batchId)
      ?.lane.kind;

  it('waits and starts the state branch again when the write of its start is busy once', async () => {
    let starts = 0;
    const shell = f.shell({
      stateBranch: () => ({
        start: async () => {
          starts++;
          if (starts === 1) throw sqliteBusy();
          return { decision: 'ready' };
        },
        flush: async () => ({ kind: 'unchanged' }),
      }),
    });
    const code = await runServe(f.setup, shell);
    assert.equal(code, 0, f.lines.join('\n'));
    assert.equal(starts, 2);
    assert.deepStrictEqual(busyLines(), [BUSY_LINE]);
    assert.equal(laneOf('12-1'), 'on_tap', f.lines.join('\n'));
  });

  it('ends with the stop, not with exit code 1, when a stop ends the wait for the state branch', async () => {
    const shell = f.shell({
      stateBranch: () => ({
        start: async () => {
          throw sqliteBusy();
        },
        flush: async () => ({ kind: 'unchanged' }),
      }),
      wait: async () => f.controller.abort(),
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    assert.deepStrictEqual(busyLines(), [BUSY_LINE]);
    assert.equal(f.lines.at(-1), 'foedrum serve: stopped');
  });

  it('waits and expires the leases of its earlier run again when that write is busy once', async () => {
    const key = attemptKey.encode({ batchId: '12-1', stepId: 'brew', attempt: 1 });
    f.store.withTransaction((tx) =>
      tx.putLease({
        attemptKey: key,
        owner: f.lock.owner,
        expiresAt: new Date(t0.getTime() + 3.6e6),
      }),
    );
    let writes = 0;
    const inner = f.store;
    f.store = {
      ...inner,
      withTransaction: (fn) =>
        inner.withTransaction((tx) =>
          fn({
            ...tx,
            putLease: (lease) => {
              writes++;
              if (writes === 1) throw sqliteBusy();
              tx.putLease(lease);
            },
          }),
        ),
    };
    const code = await runServe(f.setup, f.shell());
    assert.equal(code, 0, f.lines.join('\n'));
    assert.ok(writes >= 2, 'the lease was written again after the busy one');
    assert.deepStrictEqual(busyLines(), [BUSY_LINE]);
    assert.equal(laneOf('12-1'), 'on_tap', f.lines.join('\n'));
  });
});
