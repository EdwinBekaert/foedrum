// `foedrum serve` over a database that is busy (#1623): a write that gets SQLITE_BUSY, because a
// command holds the store's write lock, makes serve say so in one line, wait and go on, never end
// with exit code 1. A fake store whose one write throws what node:sqlite throws; serve over a fake
// clock and waits, so no real time passes (CLAUDE.md: no test holds the wall clock to a limit).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStoreTransaction } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';
import { windDownCommand } from '../helpers/wind-down.ts';

const BUSY = /busy|locked/i;

/** What the real store throws when another connection holds the write lock, taken from a real one. */
const lockFailure = (): Error => {
  const dir = makeTempDir('serve-busy');
  const holder = openSqliteEventStore(join(dir.path, 'foedrum.db'));
  const waiting = openSqliteEventStore(join(dir.path, 'foedrum.db'), { busyTimeoutMs: 1 });
  try {
    let failure: unknown;
    holder.withTransaction(() => {
      try {
        waiting.withTransaction(() => undefined);
      } catch (error) {
        failure = error;
      }
    });
    assert.ok(failure instanceof Error, 'the second writer got an error');
    assert.match(failure.message, /database is locked/);
    return failure;
  } finally {
    waiting.close();
    holder.close();
    dir.remove();
  }
};
const lockFailureOnce = lockFailure();
const busy = (): Error => lockFailureOnce;

describe('runServe over a busy database (#1623)', () => {
  const f = serveFixture();

  /** The fixture's store, whose transactions write through what `wrap` makes of each one. */
  const wrapWrites = (
    wrap: (tx: EventStoreTransaction) => Partial<EventStoreTransaction>,
  ): void => {
    const inner = f.store;
    f.store = {
      ...inner,
      withTransaction: (fn) => inner.withTransaction((tx) => fn({ ...tx, ...wrap(tx) })),
    };
  };
  /** Whether this is the first call: the one that gets SQLITE_BUSY. */
  const firstCall = () => {
    const seen = { calls: 0 };
    return {
      seen,
      busyNow: (): boolean => {
        seen.calls++;
        return seen.calls === 1;
      },
    };
  };
  const busyLines = (): string[] => f.lines.filter((line) => BUSY.test(line));
  const laneOf = (batchId: string) =>
    createCommandLog({ store: f.store, recipes: f.setup.recipes }).state().batches.get(batchId)
      ?.lane.kind;

  it('says so in one line, waits and writes its alive record at the next pass, and brews on', async () => {
    const order: string[] = [];
    const { busyNow } = firstCall();
    wrapWrites((tx) => ({
      putServeSeen: (at) => {
        if (busyNow()) {
          order.push('busy');
          throw busy();
        }
        order.push('seen');
        tx.putServeSeen(at);
      },
    }));
    const base = f.shell();
    const shell = f.shell({
      wait: async (ms, signal) => {
        order.push('wait');
        await base.wait(ms, signal);
      },
    });
    const code = await runServe(f.setup, shell);
    assert.equal(code, 0, f.lines.join('\n'));
    assert.equal(busyLines().length, 1, f.lines.join('\n'));
    // It waited before it wrote again, and the next pass did write.
    assert.deepStrictEqual(order.slice(0, 3), ['busy', 'wait', 'seen']);
    assert.notEqual(f.store.serveSeen(), undefined);
    assert.equal(laneOf('12-1'), 'on_tap', f.lines.join('\n'));
  });

  it('goes on when the record of a slow loop is busy, saying so in one line', async () => {
    let now = t0.getTime();
    let started = 0;
    const base = f.shell();
    const { busyNow, seen } = firstCall();
    wrapWrites((tx) => ({
      putSlowLoop: (loop) => {
        if (busyNow()) throw busy();
        tx.putSlowLoop(loop);
      },
    }));
    const shell = f.shell({
      clock: () => new Date(now),
      wait: async (ms, signal) => {
        now += 5_000;
        await base.wait(ms, signal);
      },
      runner: (claude, plan) => {
        const runner = base.runner(claude, plan);
        return {
          ...runner,
          start: (attempt) => {
            started++;
            if (started === 1) now += 61_000;
            return runner.start(attempt);
          },
        };
      },
    });
    const code = await runServe(f.setup, shell);
    assert.equal(code, 0, f.lines.join('\n'));
    assert.ok(started >= 1, 'a brewer attempt started');
    // The busy call is the first; the loop is in the store only when serve wrote it again.
    assert.ok(seen.calls >= 2, 'the slow loop was written again after the busy one');
    assert.ok((f.store.slowLoop()?.ms ?? 0) >= 61_000, JSON.stringify(f.store.slowLoop()));
    assert.equal(busyLines().length, 1, f.lines.join('\n'));
    assert.equal(laneOf('12-1'), 'on_tap');
  });

  it('ends the wind-down it was asked for when the write of its end is busy once', async () => {
    const { busyNow, seen } = firstCall();
    wrapWrites((tx) => ({
      append: (event) => {
        if (event.type === 'wind_down.ended' && busyNow()) throw busy();
        return tx.append(event);
      },
    }));
    let waits = 0;
    const wait = async () => {
      waits++;
      if (waits === 1) {
        const decision = createCommandLog({ store: f.store, recipes: f.setup.recipes }).issue(
          windDownCommand({ by: 'ann' }),
          t0,
        );
        assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
      }
      // A guard against a serve that never stops: the test then fails on its own lines.
      if (waits > 80) f.controller.abort();
    };
    const code = await runServe(f.setup, f.shell({ wait }));
    assert.equal(code, 0, f.lines.join('\n'));
    assert.ok(seen.calls >= 1, 'the end of the wind-down was written');
    assert.deepStrictEqual(
      f.types().filter((type) => type.startsWith('wind_down')),
      ['wind_down.started', 'wind_down.ended'],
    );
    assert.equal(busyLines().length, 1, f.lines.join('\n'));
  });

  it('still ends with exit code 1, saying why, on a write that fails for another reason: regression test', async () => {
    wrapWrites(() => ({
      putServeSeen: () => {
        throw new Error('disk image is malformed');
      },
    }));
    assert.equal(await runServe(f.setup, f.shell()), 1);
    assert.equal(f.lines.at(-1), 'foedrum serve: disk image is malformed');
  });

  it('stops with exit code 0 when it is stopped while its write is still busy', async () => {
    wrapWrites(() => ({
      putServeSeen: () => {
        throw busy();
      },
    }));
    const shell = f.shell({ wait: async () => f.controller.abort() });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    assert.equal(busyLines().length, 1, f.lines.join('\n'));
    assert.equal(f.lines.at(-1), 'foedrum serve: stopped');
  });

  it('runs no tick when a stop ends the retry of its alive record (#1750)', async () => {
    wrapWrites(() => ({
      putServeSeen: () => {
        throw busy();
      },
    }));
    const before = f.types();
    let started = 0;
    const base = f.shell();
    const shell = f.shell({
      wait: async () => f.controller.abort(),
      runner: (claude, plan) => {
        const runner = base.runner(claude, plan);
        return {
          ...runner,
          start: (attempt) => {
            started++;
            return runner.start(attempt);
          },
        };
      },
    });
    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));
    assert.equal(started, 0, 'no brewer attempt started: the tick did not run');
    assert.deepStrictEqual(f.types(), before);
    assert.equal(f.lines.at(-1), 'foedrum serve: stopped');
  });

  it('waits, saying once that the database is busy, when a command holds the lock as serve ends a left-over wind-down at startup (#1750)', async () => {
    const decision = createCommandLog({ store: f.store, recipes: f.setup.recipes }).issue(
      windDownCommand({ by: 'ann' }),
      t0,
    );
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    const { busyNow, seen } = firstCall();
    wrapWrites((tx) => ({
      append: (event) => {
        if (event.type === 'wind_down.ended' && busyNow()) throw busy();
        return tx.append(event);
      },
    }));
    const code = await runServe(f.setup, f.shell());
    assert.equal(code, 0, f.lines.join('\n'));
    assert.deepStrictEqual(busyLines(), [
      'foedrum serve: the database is busy, another command holds its write lock; trying again',
    ]);
    assert.ok(seen.calls >= 2, 'the end of the wind-down was written again after the busy one');
    assert.deepStrictEqual(
      f.types().filter((type) => type.startsWith('wind_down')),
      ['wind_down.started', 'wind_down.ended'],
    );
    assert.equal(laneOf('12-1'), 'on_tap', f.lines.join('\n'));
  });
});
