// `foedrum serve` measures each loop (#1566): a loop that took longer than 60 s says one line on its
// terminal and records itself in the store for `foedrum status` and `foedrum doctor`; a quick loop
// does neither. Serve over a fake clock that the waits move, and a brewer's start that moves it
// too, so the loop takes the time a test gives it and no real time passes (CLAUDE.md: no test holds
// the wall clock to a limit).

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const SECOND = 1000;
const SLOW_LINE = /^foedrum serve: a loop took /;

describe('runServe: a loop that takes long (#1566)', () => {
  const f = serveFixture();

  /**
   * Serves until the batch is cleaned. The first brewer attempt takes `startMs` to start, on the
   * clock, and each wait between two ticks takes `pauseMs`, which is no part of a loop. The cleanup
   * of the ended batch runs beside the tick (#345): the pause that follows its start leaves the clock
   * alone and the later ones wait for its end, so the pause's time is not the cleanup's.
   */
  const served = async (startMs: number, pauseMs = 5 * SECOND) => {
    let now = t0.getTime();
    let started = 0;
    const stamped: { at: number; line: string }[] = [];
    const settingsFolder = join(f.dir.path, 'attempt-settings', '12-1');
    let cleanBegun = false;
    let cleanSettled: () => void = () => {};
    const cleanDone = new Promise<void>((resolve) => {
      cleanSettled = resolve;
    });
    // The cleanup goes on to the settings cleaner after the manager's clean, which removes its folder
    // on the thread pool: the folder going is the end, and the turns given to it only guard against a hang.
    const cleanEnded = async (): Promise<void> => {
      await cleanDone;
      for (let polls = 0; polls < 100_000; polls++) {
        if (!existsSync(settingsFolder)) break;
        await new Promise((resolve) => setImmediate(resolve));
      }
    };
    // The settings folder going is seen one turn before the cleanup's end reaches the driver, so the
    // first pause after the cleanup began leaves the clock alone: a pause that overlaps a running
    // cleanup is time the cleanup took, which serve says.
    let overlapped = false;
    const base = f.shell();
    const shell = f.shell({
      clock: () => new Date(now),
      wait: async (ms, signal) => {
        if (cleanBegun && !overlapped) {
          overlapped = true;
          await base.wait(ms, signal);
          return;
        }
        if (cleanBegun) await cleanEnded();
        now += pauseMs;
        await base.wait(ms, signal);
      },
      worktrees: async (repository) => {
        const inner = await base.worktrees(repository);
        return {
          ...inner,
          // The cleanup at a driver's start covers every batch: only a batch's own is the one to end.
          clean: async (claims, scope) => {
            if (scope?.batchId === undefined) return inner.clean(claims, scope);
            cleanBegun = true;
            try {
              return await inner.clean(claims, scope);
            } finally {
              cleanSettled();
            }
          },
        };
      },
      out: (line) => {
        stamped.push({ at: now, line });
      },
      runner: (claude, plan) => {
        const inner = base.runner(claude, plan);
        return {
          ...inner,
          start: (attempt) => {
            started++;
            if (started === 1) now += startMs;
            return inner.start(attempt);
          },
        };
      },
    });
    const code = await runServe(f.setup, shell);
    return { code, stamped, started, elapsed: now - t0.getTime() };
  };

  const slowLines = (stamped: readonly { line: string }[]) =>
    stamped.filter(({ line }) => SLOW_LINE.test(line));

  describe('a tick of 61 s, in the drive of one batch', () => {
    it('says one line on its terminal: how long the loop took, and its slow part with its batch', async () => {
      const { code, stamped, started } = await served(61 * SECOND);
      assert.equal(code, 0, stamped.map(({ line }) => line).join('\n'));
      assert.ok(started >= 1, 'a brewer attempt started');
      const lines = slowLines(stamped);
      assert.equal(lines.length, 1, stamped.map(({ line }) => line).join('\n'));
      const line = lines[0]?.line ?? '';
      assert.match(line, /^foedrum serve: a loop took 61 s; slowest: /);
      assert.match(line, /drive 12-1 61 s/);
    });

    it('records the loop in the store: when it ended, how long it took, and its slowest parts, three at most, slowest first', async () => {
      const { stamped } = await served(61 * SECOND);
      const slow = f.store.slowLoop();
      assert.equal(slow?.ms, 61 * SECOND);
      const printed = stamped.find(({ line }) => SLOW_LINE.test(line));
      // The loop ended when its line was said, before the pause that follows it.
      assert.equal(slow?.at.getTime(), printed?.at);
      const parts = slow?.slowest ?? [];
      assert.ok(parts.length >= 1 && parts.length <= 3, JSON.stringify(parts));
      assert.ok(
        parts.some(
          ({ part, batchId, ms }) => part === 'drive' && batchId === '12-1' && ms === 61 * SECOND,
        ),
        JSON.stringify(parts),
      );
      for (const [n, { ms }] of parts.entries()) {
        assert.ok(ms <= (parts[n - 1]?.ms ?? Number.POSITIVE_INFINITY), JSON.stringify(parts));
      }
    });
  });

  describe('a tick of 59 s', () => {
    it('says nothing of a slow loop, and the brewer still started: regression test', async () => {
      const { code, stamped, started, elapsed } = await served(59 * SECOND);
      assert.equal(code, 0, stamped.map(({ line }) => line).join('\n'));
      assert.ok(started >= 1, 'a brewer attempt started');
      assert.ok(elapsed >= 59 * SECOND, `${elapsed} ms on the clock`);
      assert.deepEqual(slowLines(stamped), []);
      assert.match(stamped[0]?.line ?? '', /^foedrum serve: brewing for /);
    });

    it('records no loop', async () => {
      await served(59 * SECOND);
      assert.equal(f.store.slowLoop(), undefined);
    });
  });

  describe('a pause of 70 s between two quick ticks', () => {
    it('is no part of a loop, so it says nothing of a slow loop: regression test', async () => {
      const { code, stamped, started, elapsed } = await served(0, 70 * SECOND);
      assert.equal(code, 0, stamped.map(({ line }) => line).join('\n'));
      assert.ok(started >= 1, 'a brewer attempt started');
      assert.ok(elapsed >= 70 * SECOND, `${elapsed} ms on the clock`);
      assert.deepEqual(slowLines(stamped), []);
    });

    it('records no loop', async () => {
      await served(0, 70 * SECOND);
      assert.equal(f.store.slowLoop(), undefined);
    });
  });
});
