// The mark of a command when the process is asked to stop while it reads the store
// (clearedOnStop): the line comes off the screen, the process ends, and no listener stays after
// the call. A fake screen and a fake process: no signal is sent.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ASCII_MARKS } from '../../src/cli/live-terminal.ts';
import { clearedOnStop, type StopHost, waitMark } from '../../src/cli/wait-mark.ts';
import { fakeScreen } from '../helpers/fake-screen.ts';
import { virtualTimeline } from '../helpers/virtual-timeline.ts';

const START = new Date('2026-12-09T10:00:00.000Z');
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];

/** A process that keeps the listeners it was given, and the exit codes it was asked for. */
const fakeHost = () => {
  const listeners = new Map<string, () => void>();
  const exits: number[] = [];
  const host: StopHost = {
    on: (name, handler) => {
      listeners.set(name, handler);
    },
    off: (name, handler) => {
      if (listeners.get(name) === handler) listeners.delete(name);
    },
    exit: (code) => {
      exits.push(code);
      return undefined as never;
    },
  };
  return { host, listeners, exits };
};

const marked = () => {
  const screen = fakeScreen(80, ASCII_MARKS);
  const timeline = virtualTimeline(START, 600_000);
  const mark = waitMark({
    terminal: screen.terminal,
    clock: timeline.clock,
    wait: timeline.wait,
    signal: new AbortController().signal,
  });
  return { screen, timeline, mark };
};

describe('clearedOnStop', () => {
  it('takes the mark off the screen and ends the process with 130 on each stop signal while the call runs', async () => {
    for (const name of STOP_SIGNALS) {
      const { screen, timeline, mark } = marked();
      const { host, listeners, exits } = fakeHost();
      await clearedOnStop(
        mark,
        screen.terminal,
        host,
      )('reading the Brewery…', async () => {
        await timeline.lag(1_000);
        assert.ok(screen.drawn() !== undefined, `${name}: the mark is on screen`);
        listeners.get(name)?.();
        assert.equal(screen.drawn(), undefined, `${name}: the mark is still on screen`);
      });
      assert.deepEqual(exits, [130], name);
    }
  });

  it('listens for every stop signal while the call runs, and for none after it', async () => {
    const { screen, mark } = marked();
    const { host, listeners } = fakeHost();
    let during: string[] = [];
    await clearedOnStop(
      mark,
      screen.terminal,
      host,
    )('reading the Brewery…', async () => {
      during = [...listeners.keys()];
    });
    assert.deepEqual(during.sort(), [...STOP_SIGNALS].sort());
    assert.deepEqual([...listeners.keys()], []);
  });

  it('listens for none after a call that fails, and rethrows its error', async () => {
    const { screen, mark } = marked();
    const { host, listeners } = fakeHost();
    const boom = new Error('the store could not be read');
    await assert.rejects(
      clearedOnStop(
        mark,
        screen.terminal,
        host,
      )('reading the Brewery…', async () => {
        throw boom;
      }),
      (error) => error === boom,
    );
    assert.deepEqual([...listeners.keys()], []);
  });

  it('listens for nothing without a terminal, so a stop signal ends the process as it always does', async () => {
    const { mark } = marked();
    const { host, listeners } = fakeHost();
    let during = -1;
    const answer = await clearedOnStop(
      mark,
      undefined,
      host,
    )('reading the Brewery…', async () => {
      during = listeners.size;
      return 'folded';
    });
    assert.deepEqual({ answer, during }, { answer: 'folded', during: 0 });
  });
});
