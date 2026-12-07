// `foedrum serve` over a database that stays busy (#1640): the first busy write says so in one line,
// the lines after it are a reminder every five minutes that names how long serve has waited, never one
// each pass, and serve never gives up: it waits as long as the lock is held, and goes on when it lets
// go. A fake store that stays busy for a stretch of a fake clock that only serve's waits move, so no
// real time passes (CLAUDE.md: no test holds the wall clock to a limit).

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStoreTransaction } from '../../src/engine/event-store.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { windDownCommand } from '../helpers/wind-down.ts';

const MINUTE = 60_000;
const FIRST_LINE =
  'foedrum serve: the database is busy, another command holds its write lock; trying again';

/** What node:sqlite throws when another connection holds the write lock: SQLITE_BUSY in `errcode`. */
const busy = (): Error => Object.assign(new Error('database is locked'), { errcode: 5 });

describe('runServe over a database that stays busy (#1640)', () => {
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
  const busyLines = (): string[] => f.lines.filter((line) => /busy/i.test(line));
  const laneOf = (batchId: string) =>
    createCommandLog({ store: f.store, recipes: f.setup.recipes }).state().batches.get(batchId)
      ?.lane.kind;

  /** The clock moves only when serve waits: by the time it waits for. */
  let now = t0.getTime();
  beforeEach(() => {
    now = t0.getTime();
  });
  const sinceStart = (): number => now - t0.getTime();
  /** Stops serve once `done` holds, or at six hours, so a serve that never stops fails on its lines. */
  const ticking = (done: () => boolean) => ({
    clock: () => new Date(now),
    wait: async (ms: number) => {
      now += ms;
      if (done() || sinceStart() > 360 * MINUTE) f.controller.abort();
    },
  });
  /** The alive record is busy while the clock is inside one of the spells, each `[from, until)`. */
  const busyDuring = (...spells: [number, number][]): void => {
    wrapWrites((tx) => ({
      putServeSeen: (at) => {
        if (spells.some(([from, until]) => sinceStart() >= from && sinceStart() < until)) {
          throw busy();
        }
        tx.putServeSeen(at);
      },
    }));
  };
  const onTapAfter = (minutes: number) => () =>
    sinceStart() >= minutes * MINUTE && laneOf('12-1') === 'on_tap';

  it('says so in one line, and nothing more, while the wait is under five minutes', async () => {
    busyDuring([0, 4 * MINUTE]);
    const code = await runServe(f.setup, f.shell(ticking(onTapAfter(4))));
    assert.equal(code, 0, f.lines.join('\n'));
    assert.deepStrictEqual(busyLines(), [FIRST_LINE]);
    assert.equal(laneOf('12-1'), 'on_tap', f.lines.join('\n'));
  });

  it('reminds every five minutes, naming how long it has waited, and not at each pass', async () => {
    busyDuring([0, 12 * MINUTE]);
    const code = await runServe(f.setup, f.shell(ticking(onTapAfter(12))));
    assert.equal(code, 0, f.lines.join('\n'));
    const lines = busyLines();
    assert.equal(lines.length, 3, lines.join('\n'));
    assert.equal(lines[0], FIRST_LINE);
    assert.match(lines[1] ?? '', /busy for 5 minutes/);
    assert.match(lines[2] ?? '', /busy for 10 minutes/);
  });

  it('never gives up: it waits out a lock held for three hours, then writes and brews on', async () => {
    busyDuring([0, 180 * MINUTE]);
    const code = await runServe(f.setup, f.shell(ticking(onTapAfter(180))));
    assert.equal(code, 0, f.lines.join('\n'));
    assert.match(busyLines().at(-1) ?? '', /busy for 175 minutes/);
    assert.notEqual(f.store.serveSeen(), undefined);
    assert.equal(laneOf('12-1'), 'on_tap', f.lines.join('\n'));
  });

  it('starts the count again for a second spell, so a short one after a short one stays one line', async () => {
    // Four minutes busy, a pass free, two minutes busy: six minutes since the first, never five in a row.
    busyDuring([0, 4 * MINUTE], [5 * MINUTE, 7 * MINUTE]);
    const code = await runServe(f.setup, f.shell(ticking(onTapAfter(8))));
    assert.equal(code, 0, f.lines.join('\n'));
    assert.deepStrictEqual(busyLines(), [FIRST_LINE, FIRST_LINE]);
  });

  it('stops with exit code 0 when it is stopped during a long wait, after its reminder', async () => {
    busyDuring([0, 360 * MINUTE]);
    const code = await runServe(f.setup, f.shell(ticking(() => sinceStart() >= 7 * MINUTE)));
    assert.equal(code, 0, f.lines.join('\n'));
    const lines = busyLines();
    assert.equal(lines.length, 2, lines.join('\n'));
    assert.match(lines[1] ?? '', /busy for 5 minutes/);
    assert.equal(f.lines.at(-1), 'foedrum serve: stopped');
  });

  it('reminds the same way when the write that ends a wind-down stays busy', async () => {
    wrapWrites((tx) => ({
      append: (event) => {
        if (event.type === 'wind_down.ended' && sinceStart() < 6 * MINUTE) throw busy();
        return tx.append(event);
      },
    }));
    let waits = 0;
    const clocked = ticking(() => false);
    const wait = async (ms: number) => {
      waits++;
      if (waits === 1) {
        const decision = createCommandLog({ store: f.store, recipes: f.setup.recipes }).issue(
          windDownCommand({ by: 'ann' }),
          t0,
        );
        assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
      }
      await clocked.wait(ms);
    };
    const code = await runServe(f.setup, f.shell({ clock: clocked.clock, wait }));
    assert.equal(code, 0, f.lines.join('\n'));
    const lines = busyLines();
    assert.equal(lines.length, 2, lines.join('\n'));
    assert.equal(lines[0], FIRST_LINE);
    assert.match(lines[1] ?? '', /busy for 5 minutes/);
    assert.equal(f.lines.at(-1), 'foedrum serve: stopped: nothing brews, as the wind-down asked');
  });

  it('still ends with exit code 1, saying why, when a write fails for another reason after a long busy spell: regression test', async () => {
    wrapWrites(() => ({
      putServeSeen: () => {
        if (sinceStart() < 6 * MINUTE) throw busy();
        throw new Error('disk image is malformed');
      },
    }));
    const code = await runServe(f.setup, f.shell(ticking(() => false)));
    assert.equal(code, 1, f.lines.join('\n'));
    assert.equal(f.lines.at(-1), 'foedrum serve: disk image is malformed');
  });
});
