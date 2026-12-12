// The parts of a serve tick that a slow loop names (#1661): the state branch flush, the effects of
// each batch (both passes added up), the ends of the attempts a drive collects, and the cleanup of
// each ended batch, which runs beside the tick and is timed where it ends (#345). Serve over a fake clock that only the
// waits and the one call a test makes slow move, so each loop takes the time a test gives it and no
// real time passes (CLAUDE.md: no test holds the wall clock to a limit).

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import { fakeBranchPush } from '../helpers/fake-branch-push.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const SECOND = 1000;
const SLOW_LINE = /^foedrum serve: a loop took /;
const STATUS_COMMENT = '/repos/Acme/Brewery/issues/12/comments';
const OPEN_PULL_REQUEST = '/repos/acme/web/pulls';

/** The calls that take time on the clock, in milliseconds. A call named once takes it the first time only. */
interface Slow {
  /** Each state branch flush: one a tick. */
  flush?: number;
  /** The first branch push, an action of the effects' second pass. */
  push?: number;
  /** The first write of the batch's status comment, in the effects' first pass. */
  statusComment?: number;
  /** The first pull request opened, in the effects' second pass. */
  openPullRequest?: number;
  /** The first read of the tip of an attempt's branch, when its end is collected. */
  tip?: number;
  /** The first cleanup of an ended batch, which runs beside the tick and ends in a later one. */
  clean?: number;
}

describe('runServe: the parts of a slow tick (#1661)', () => {
  const f = serveFixture();

  /** Serves until the batch is cleaned, with the calls of `slow` taking their time on the clock. */
  const served = async (slow: Slow) => {
    let now = t0.getTime();
    const spent = new Set<string>();
    const lag = (call: keyof Slow, always = false): void => {
      if (!always && spent.has(call)) return;
      spent.add(call);
      now += slow[call] ?? 0;
    };
    const stamped: string[] = [];
    // A slow cleanup runs beside the tick (#345): it is held until the flush of a tick, and that
    // flush waits for it, so the cleanup ends inside the loop whose line names it, not in the pause.
    // A cleanup the drive itself waits for never sees that flush: it gives up after a few hundred
    // macrotasks and `heldUntil` says so.
    const settingsFolder = join(f.dir.path, 'attempt-settings', '12-1');
    let cleanBegun = false;
    let flushed = false;
    let heldUntil: 'flush' | 'fallback' | undefined;
    let cleanSettled: () => void = () => {};
    const cleanDone = new Promise<void>((resolve) => {
      cleanSettled = resolve;
    });
    const base = f.shell();
    const gh = ghOver(f.api.fetch).exec;
    const shell = f.shell({
      clock: () => new Date(now),
      wait: async (ms, signal) => {
        now += 5 * SECOND;
        await base.wait(ms, signal);
      },
      out: (line) => {
        stamped.push(line);
      },
      gh: (file, args, options) => {
        const posted = args[args.indexOf('--method') + 1] === 'POST';
        if (posted && args.at(-3) === STATUS_COMMENT) lag('statusComment');
        if (posted && args.at(-3) === OPEN_PULL_REQUEST) lag('openPullRequest');
        return gh(file, args, options);
      },
      stateBranch: () => ({
        start: async () => ({ decision: 'ready' }),
        flush: async () => {
          lag('flush', true);
          if (cleanBegun) {
            flushed = true;
            await cleanDone;
            // The batch's cleanup goes on to the settings cleaner after the manager's clean: the
            // flush waits for its files to go too, so the pass ends inside this tick.
            for (let polls = 0; polls < 300; polls++) {
              if (!existsSync(settingsFolder)) break;
              await new Promise((resolve) => setImmediate(resolve));
            }
          }
          return { kind: 'unchanged' };
        },
      }),
      push: (repository) =>
        fakeBranchPush({
          push: async (commit, branch) => {
            f.pushes.push(`${repository.repo} ${commit} ${branch}`);
            lag('push');
          },
        }),
      worktrees: async () => {
        const inner = fakeWorktrees({ root: join(f.dir.path, 'acme.web', 'attempts') });
        return {
          ...inner,
          tip: async (ref) => {
            lag('tip');
            return inner.tip(ref);
          },
          // The cleanup at a driver's start covers every batch: only a batch's own is slow.
          clean: async (claims, scope) => {
            if (scope?.batchId === undefined || slow.clean === undefined) {
              return inner.clean(claims, scope);
            }
            cleanBegun = true;
            for (let polls = 0; !flushed; polls++) {
              if (polls >= 300) break;
              await new Promise((resolve) => setImmediate(resolve));
            }
            heldUntil = flushed ? 'flush' : 'fallback';
            lag('clean');
            try {
              return await inner.clean(claims, scope);
            } finally {
              cleanSettled();
            }
          },
        };
      },
    });
    const code = await runServe(f.setup, shell);
    return {
      code,
      stamped,
      heldUntil,
      slowLines: stamped.filter((line) => SLOW_LINE.test(line)),
    };
  };

  /** The stored slowest parts of the last slow loop, as `part ms` or `part batch ms`. */
  const storedParts = (): string[] =>
    (f.store.slowLoop()?.slowest ?? []).map(
      ({ part, batchId, ms }) => `${part}${batchId === undefined ? '' : ` ${batchId}`} ${ms}`,
    );

  describe('a state branch flush of 61 s', () => {
    it('says the state branch flush with its time in the slow loop line', async () => {
      const { code, stamped, slowLines } = await served({ flush: 61 * SECOND });
      assert.equal(code, 0, stamped.join('\n'));
      assert.ok(slowLines.length >= 1, stamped.join('\n'));
      for (const line of slowLines) {
        assert.match(line, /^foedrum serve: a loop took 61 s; slowest: .*state branch flush 61 s/);
      }
    });

    it('records the state branch flush in the store, with no batch', async () => {
      await served({ flush: 61 * SECOND });
      assert.ok(storedParts().includes('state branch flush 61000'), storedParts().join(', '));
    });
  });

  describe('the effects of a batch', () => {
    it('are named with their batch when a branch push of the second pass takes 61 s', async () => {
      const { stamped, slowLines } = await served({ push: 61 * SECOND });
      assert.equal(slowLines.length, 1, stamped.join('\n'));
      assert.match(slowLines[0] ?? '', /slowest: .*effects 12-1 61 s/);
      assert.ok(storedParts().includes('effects 12-1 61000'), storedParts().join(', '));
    });

    it('are named with their batch when an effect of the first pass takes 61 s', async () => {
      const { stamped, slowLines } = await served({ statusComment: 61 * SECOND });
      assert.equal(slowLines.length, 1, stamped.join('\n'));
      assert.match(slowLines[0] ?? '', /slowest: .*effects 12-1 61 s/);
      assert.ok(storedParts().includes('effects 12-1 61000'), storedParts().join(', '));
    });

    it('add up the two passes of a tick: 35 s in the first and 35 s in the second are 70 s', async () => {
      const { stamped, slowLines } = await served({
        statusComment: 35 * SECOND,
        openPullRequest: 35 * SECOND,
      });
      assert.equal(slowLines.length, 1, stamped.join('\n'));
      assert.match(slowLines[0] ?? '', /^foedrum serve: a loop took 70 s; slowest: /);
      assert.match(slowLines[0] ?? '', /effects 12-1 70 s/);
      assert.ok(storedParts().includes('effects 12-1 70000'), storedParts().join(', '));
    });
  });

  describe('the ends of the attempts a drive collects', () => {
    it('are one part with no batch: reading the tip of an attempt that took 61 s', async () => {
      const { stamped, slowLines } = await served({ tip: 61 * SECOND });
      assert.equal(slowLines.length, 1, stamped.join('\n'));
      assert.match(slowLines[0] ?? '', /slowest: .*drive ends 61 s/);
      assert.ok(storedParts().includes('drive ends 61000'), storedParts().join(', '));
    });
  });

  describe('the cleanup of an ended batch', () => {
    it('is named with its batch when it takes 61 s', async () => {
      const { stamped, slowLines, heldUntil } = await served({ clean: 61 * SECOND });
      assert.equal(heldUntil, 'flush', 'the cleanup ran beside a tick, which went on to a flush');
      assert.equal(slowLines.length, 1, stamped.join('\n'));
      assert.match(slowLines[0] ?? '', /slowest: .*cleanup 12-1 (?:6[1-9]|[7-9]\d|\d{3,}) s/);
      const stored = f.store.slowLoop()?.slowest.find(({ part }) => part === 'cleanup');
      assert.equal(stored?.batchId, '12-1', storedParts().join(', '));
      assert.ok((stored?.ms ?? 0) >= 61 * SECOND, storedParts().join(', '));
    });
  });

  describe('two slow parts of one tick', () => {
    it('are each named with their own time, the slowest first, and neither takes the other', async () => {
      // The flush of every tick takes 25 s: the tick that reads a tip for 40 s takes 65 s.
      const { stamped, slowLines } = await served({ flush: 25 * SECOND, tip: 40 * SECOND });
      assert.equal(slowLines.length, 1, stamped.join('\n'));
      assert.match(slowLines[0] ?? '', /slowest: .*drive ends 40 s.*state branch flush 25 s/);
      const parts = storedParts();
      assert.ok(parts.includes('drive ends 40000'), parts.join(', '));
      assert.ok(parts.includes('state branch flush 25000'), parts.join(', '));
    });
  });

  describe('a tick with no slow call', () => {
    it('says nothing of a slow loop and records none: regression test', async () => {
      const { code, stamped, slowLines } = await served({});
      assert.equal(code, 0, stamped.join('\n'));
      assert.deepEqual(slowLines, []);
      assert.equal(f.store.slowLoop(), undefined);
    });
  });
});
