// `foedrum serve` stopped while the end of its wind-down is still busy (#1623): the end is never
// recorded, so its last line says only that it stopped. The busy error carries an extended code
// (SQLITE_BUSY_RECOVERY), which serve takes for a busy database as well.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { windDownCommand } from '../helpers/wind-down.ts';

describe('runServe stopped while the end of a wind-down is busy (#1623)', () => {
  const f = serveFixture();

  it('says "stopped", not that the wind-down ended, and records no end', async () => {
    const inner = f.store;
    let busyHit = false;
    f.store = {
      ...inner,
      withTransaction: (fn) =>
        inner.withTransaction((tx) =>
          fn({
            ...tx,
            append: (event) => {
              if (event.type !== 'wind_down.ended') return tx.append(event);
              busyHit = true;
              throw Object.assign(new Error('database is locked'), { errcode: 261 });
            },
          }),
        ),
    };
    let waits = 0;
    const wait = async () => {
      waits++;
      if (busyHit) f.controller.abort();
      else if (waits === 1) {
        const decision = createCommandLog({ store: inner, recipes: f.setup.recipes }).issue(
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
    assert.ok(busyHit, 'the end of the wind-down was tried');
    assert.equal(f.lines.at(-1), 'foedrum serve: stopped');
    assert.deepStrictEqual(
      f.types().filter((type) => type.startsWith('wind_down')),
      ['wind_down.started'],
    );
  });
});
