// The lines `foedrum serve` prints for the commands a person types while it runs (#1680), through
// runServe: a command typed between two ticks shows within one tick, in the filters of every lasting
// line, and the commands that were there before serve started show nothing. serve's shell of
// serve.test.ts over an in-memory store: nothing starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import type { BrewerRunner } from '../../src/engine/brewer-runner.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Command } from '../../src/engine/decide.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';
import { windDownCommand } from '../helpers/wind-down.ts';

// A batch that brews for good: serve ends by the test's own stop, never by the batch.
const hanging: BrewerRunner = {
  start: () => ({ ended: new Promise(() => {}), stop: () => {} }),
  progress: () => undefined,
};

const pause = (why?: string): Command => ({
  kind: 'pause',
  by: 'ada',
  via: 'terminal',
  ...(why === undefined ? {} : { why }),
});
const proceed: Command = { kind: 'continue', by: 'ada', via: 'terminal' };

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
  /** The lasting lines about a person's command, which name who typed it and from where. */
  const told = () => f.lines.filter((line) => / by [a-z]+ via [a-z]+\b/.test(line));

  describe('a command typed while it runs (#1680)', () => {
    it('prints the line of a pause within the tick that folds it', async () => {
      // Typed in the wait after the third tick; the fourth tick folds it, and its wait stops serve.
      await served({ 3: [pause('night: winding down')] }, 4);
      assert.deepStrictEqual(
        told(),
        ['foedrum serve: paused all by ada via terminal: night: winding down'],
        f.lines.join('\n'),
      );
    });

    it('prints the line of a command once, however many ticks follow', async () => {
      await served({ 3: [pause('night')] }, 9);
      assert.deepStrictEqual(told(), ['foedrum serve: paused all by ada via terminal: night']);
    });

    it('prints the line of each command typed in one tick, in the order they were typed', async () => {
      await served({ 3: [pause('night'), proceed] }, 4);
      assert.deepStrictEqual(told(), [
        'foedrum serve: paused all by ada via terminal: night',
        'foedrum serve: continued all by ada via terminal',
      ]);
    });

    it('puts the reason on one line and shows a control character as an escape, as the other lines do', async () => {
      await served({ 3: [pause('night\nshift\u001b[2J')] }, 4);
      assert.deepStrictEqual(told(), [
        'foedrum serve: paused all by ada via terminal: night shift\\u001b[2J',
      ]);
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
      assert.deepStrictEqual(told(), ['foedrum serve: continued all by ada via terminal']);
    });
  });
});
