// What `foedrum serve` says of its checkout at its start, and the heartbeat it records for
// `foedrum status` (#1376), through runServe with the shell of serve.test.ts: the shell's `behind`
// stands for the fetch and the count, which checkout-behind.test.ts and serve-shell.test.ts test.
// A clock only the waits move; no process starts (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const MINUTE = 60_000;
const BEHIND_41 =
  'this checkout is 41 commits behind origin/main: pull and restart serve to run them';
const FETCH_FAILED =
  "could not fetch origin's main: fatal: unable to access 'https://github.com/acme/brewery.git/'";

describe('runServe and the checkout behind origin/main (#1376)', () => {
  const f = serveFixture();

  /** Serves with `behind` in its shell, or none, and says how often `behind` was asked. */
  const servedWith = async (behind: (() => Promise<string | undefined>) | undefined) => {
    let asked = 0;
    const shell = f.shell(
      behind === undefined
        ? {}
        : {
            behind: () => {
              asked++;
              return behind();
            },
          },
    );
    const code = await runServe(f.setup, shell);
    return { code, asked: () => asked };
  };

  it('says at its start how far the checkout is behind, as one of its own lines', async () => {
    const { code, asked } = await servedWith(async () => BEHIND_41);
    assert.equal(code, 0, f.lines.join('\n'));
    assert.equal(asked(), 1);
    assert.deepEqual(
      f.lines.filter((line) => line.includes('commits behind')),
      [`foedrum serve: ${BEHIND_41}`],
    );
    // At its start: among the lines before the first batch work is told, never after the batch ended.
    const at = f.lines.indexOf(`foedrum serve: ${BEHIND_41}`);
    assert.ok(at >= 0 && at < 3, f.lines.join('\n'));
  });

  it('says a failed fetch in its line and goes on to brew', async () => {
    const { code } = await servedWith(async () => FETCH_FAILED);
    assert.equal(code, 0, f.lines.join('\n'));
    assert.deepEqual(
      f.lines.filter((line) => line.includes('could not fetch')),
      [`foedrum serve: ${FETCH_FAILED}`],
    );
    assert.ok(f.types().includes('step.finished'), f.types().join());
    assert.ok(f.types().includes('batch.on_tap'), f.types().join());
  });

  it('says nothing of the checkout in its lines when it is not behind: regression test', async () => {
    const { code } = await servedWith(async () => undefined);
    assert.equal(code, 0, f.lines.join('\n'));
    assert.match(f.lines[0] ?? '', /^foedrum serve: brewing for Acme\/Brewery in /);
    assert.equal(
      f.lines.some((line) => /behind|fetch/.test(line)),
      false,
      f.lines.join('\n'),
    );
  });

  it('brews as before when its shell has no way to tell: regression test', async () => {
    const { code } = await servedWith(undefined);
    assert.equal(code, 0, f.lines.join('\n'));
    assert.ok(f.types().includes('batch.on_tap'), f.types().join());
  });
});

describe("runServe's heartbeat for foedrum status (#1376)", () => {
  const f = serveFixture();

  /** Serves for `minutes` of a clock the waits move, from the store's first time. */
  const servedFor = async (minutes: number) => {
    let now = t0.getTime();
    const shell = f.shell({
      clock: () => new Date(now),
      wait: async (ms) => {
        now += ms;
        if (now - t0.getTime() > minutes * MINUTE) f.controller.abort();
      },
    });
    return runServe(f.setup, shell);
  };

  it('records that a serve is alive, as of the time it ran', async () => {
    const code = await runServe(f.setup, f.shell());
    assert.equal(code, 0, f.lines.join('\n'));
    assert.equal(f.store.serveSeen()?.toISOString(), t0.toISOString());
  });

  it('renews it at its ticks, also once its work is done and it only waits', async () => {
    assert.equal(await servedFor(40), 0, f.lines.join('\n'));
    const seen = f.store.serveSeen()?.getTime() ?? 0;
    // The batch is on tap and cleaned in the first minutes; the rest of the 40 is idle.
    assert.ok(seen >= t0.getTime() + 35 * MINUTE, `last seen ${new Date(seen).toISOString()}`);
    assert.ok(seen <= t0.getTime() + 41 * MINUTE, `last seen ${new Date(seen).toISOString()}`);
  });

  it('records nothing before it runs', () => {
    assert.equal(f.store.serveSeen(), undefined);
  });
});
