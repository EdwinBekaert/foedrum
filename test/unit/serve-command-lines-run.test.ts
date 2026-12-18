// The lines `foedrum serve` prints for the commands a person types while it runs (#1680, #1939),
// through runServe: a command typed between two ticks shows within one tick, and one typed while a
// tick or a poll runs shows within a few seconds, from the timer beside the loop, never twice; each
// in the filters of every lasting line, and the commands that were there before serve started show
// nothing. serve's shell of serve.test.ts over an in-memory store: nothing starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Command } from '../../src/engine/decide.ts';
import { fakeWorktrees } from '../helpers/fake-worktrees.ts';
import { continueCommand, pauseCommand } from '../helpers/pause-commands.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { virtualTimeline } from '../helpers/virtual-timeline.ts';
import { windDownCommand } from '../helpers/wind-down.ts';

// A batch that brews for good: serve ends by the test's own stop, never by the batch.
const hanging: BrewerRunner = {
  start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
  progress: () => undefined,
};

const pause = (why: string): Command => pauseCommand(undefined, { why });
const proceed: Command = continueCommand();

describe('runServe', () => {
  const f = serveFixture();

  /**
   * Runs serve, with the commands a person types as the nth wait of serve begins, when it has
   * finished its nth tick, and stops it at its `stopAfter`th wait. Fails when serve stops before
   * every command was typed, so a test never passes or fails for a serve that ended too soon.
   */
  const served = async (typed: Record<number, Command[]>, stopAfter: number): Promise<void> => {
    const person = createCommandLog({ store: f.store, recipes: f.setup.recipes });
    let waits = 0;
    let issued = 0;
    const code = await runServe(
      f.setup,
      f.shell({
        runner: () => hanging,
        wait: async () => {
          waits += 1;
          for (const command of typed[waits] ?? []) {
            const decision = person.issue(command, t0);
            assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
            issued += 1;
          }
          if (waits >= stopAfter) f.controller.abort();
        },
      }),
    );
    assert.equal(code, 0, f.lines.join('\n'));
    assert.equal(issued, Object.values(typed).flat().length, `serve waited ${waits} times`);
  };
  /** The lasting lines about a person's command: a pause, a continue or a wind-down. */
  const told = () =>
    f.lines.filter((line) => /^foedrum serve: (?:paused|continued|wind-down) /.test(line));

  describe('a command typed while it runs (#1680)', () => {
    it('prints the line of a pause within the tick that folds it', async () => {
      // Typed in the wait after the third tick; the fourth tick folds it, and its wait stops serve.
      await served({ 3: [pause('night: winding down')] }, 4);
      assert.deepStrictEqual(
        told(),
        ['foedrum serve: paused all: night: winding down'],
        f.lines.join('\n'),
      );
    });

    it('prints the line of a command once, however many ticks follow', async () => {
      await served({ 3: [pause('night')] }, 9);
      assert.deepStrictEqual(told(), ['foedrum serve: paused all: night']);
    });

    it('prints the line of each command typed in one tick, in the order they were typed', async () => {
      await served({ 3: [pause('night'), proceed] }, 4);
      assert.deepStrictEqual(told(), [
        'foedrum serve: paused all: night',
        'foedrum serve: continued all',
      ]);
    });

    it('puts the reason on one line and shows a control character as an escape, as the other lines do', async () => {
      await served({ 3: [pause('night\nshift\u001b[2J')] }, 4);
      assert.deepStrictEqual(told(), ['foedrum serve: paused all: night shift\\u001b[2J']);
    });
  });

  describe('a command that was there before serve started (#1680)', () => {
    it('prints no line for it, and the line of a command typed after the start', async () => {
      // A pause and a wind-down serve finds in the store: its history, no news. Serve ends the
      // left-over wind-down itself at its start, and that end is no person's command either.
      const person = createCommandLog({ store: f.store, recipes: f.setup.recipes });
      for (const command of [pause('earlier'), windDownCommand({ by: 'ann' })]) {
        const decision = person.issue(command, t0);
        assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
      }
      await served({ 3: [proceed] }, 4);
      assert.deepStrictEqual(told(), ['foedrum serve: continued all']);
    });
  });

  describe('a command typed while a tick is slow (#1939)', () => {
    /** What "a few seconds" is for the timer beside the loop: the time the slow tick is let to last. */
    const FEW_SECONDS = 5_000;

    /**
     * Serves with a first tick that holds in the worktree of its first attempt, which the tick awaits.
     * While it holds, `early` is typed, the virtual time moves `FEW_SECONDS` for the shell's `timer`,
     * the command lines said so far are read as `during`, and `late` is typed; then the tick goes on.
     * The tick never ends on the clock: the order of events proves "before the tick ends". `before`
     * is typed before serve starts. `end` holds the command lines when serve has stopped.
     */
    const heldTick = async (commands: {
      before?: Command[];
      early?: Command[];
      late?: Command[];
    }): Promise<{ during: string[]; end: string[] }> => {
      const person = createCommandLog({ store: f.store, recipes: f.setup.recipes });
      const type = (list: Command[] | undefined): void => {
        for (const command of list ?? []) {
          const decision = person.issue(command, t0);
          assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
        }
      };
      type(commands.before);
      const timeline = virtualTimeline(t0, 600_000);
      let during: string[] | undefined;
      let waits = 0;
      const code = await runServe(
        f.setup,
        f.shell({
          runner: () => hanging,
          timer: timeline.wait,
          // Serve stops after a few ticks, so a line printed twice would show.
          wait: async () => {
            waits += 1;
            if (waits >= 4) f.controller.abort();
          },
          worktrees: async () => {
            const inner = fakeWorktrees({ root: join(f.dir.path, 'acme.web', 'attempts') });
            return {
              ...inner,
              create: async (ref, base) => {
                if (during === undefined) {
                  type(commands.early);
                  await timeline.lag(FEW_SECONDS);
                  during = told();
                  type(commands.late);
                }
                return inner.create(ref, base);
              },
            };
          },
        }),
      );
      assert.equal(code, 0, f.lines.join('\n'));
      assert.ok(during !== undefined, `the tick never reached its worktree: ${f.lines.join('\n')}`);
      return { during, end: told() };
    };

    it('a command typed during a slow tick gets its serve line before the tick ends', async () => {
      const { during } = await heldTick({ early: [pause('night')] });
      assert.deepStrictEqual(during, ['foedrum serve: paused all: night']);
    });

    it('a command line printed early is not printed again at the end of the pass', async () => {
      const { during, end } = await heldTick({ early: [pause('night')] });
      // Printed early, and then once only: the end of the pass and the ticks after it add nothing.
      assert.deepStrictEqual(during, ['foedrum serve: paused all: night']);
      assert.deepStrictEqual(end, ['foedrum serve: paused all: night']);
    });

    it('the lines of several commands typed during a slow tick are printed early, in the order they were typed', async () => {
      const { during, end } = await heldTick({ early: [pause('night'), proceed] });
      const lines = ['foedrum serve: paused all: night', 'foedrum serve: continued all'];
      assert.deepStrictEqual(during, lines);
      assert.deepStrictEqual(end, lines);
    });

    it('a command typed after the early read is printed once at the end of the pass, after the line printed early', async () => {
      const { during, end } = await heldTick({ early: [pause('night')], late: [proceed] });
      assert.deepStrictEqual(during, ['foedrum serve: paused all: night']);
      assert.deepStrictEqual(end, [
        'foedrum serve: paused all: night',
        'foedrum serve: continued all',
      ]);
    });

    it('a command that was there before serve started gets no line during a slow tick or after it: regression test', async () => {
      // A pause and its continue serve finds in the store: its history, no news, and no batch
      // stays paused, so the tick still reaches its worktree.
      const { during, end } = await heldTick({ before: [pause('earlier'), proceed] });
      assert.deepStrictEqual(during, []);
      assert.deepStrictEqual(end, []);
    });
  });
});
