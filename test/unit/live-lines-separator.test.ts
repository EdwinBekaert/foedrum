// The separator `foedrum serve` draws between its history and its live lines (#2007): part of the
// lines' frame on the tmux screen model of test/helpers/tmux-screen.ts, so it goes, comes back and
// rewraps with them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLiveLines, type LiveBatch } from '../../src/cli/live-line.ts';
import { liveLinesTerminal, separated, separatorOf } from '../../src/cli/live-terminal.ts';
import { cuedTimers } from '../helpers/load.ts';
import { t0 } from '../helpers/serve-fixture.ts';
import { tmuxScreen } from '../helpers/tmux-screen.ts';

/** A batch's live line, `length` characters long. */
const batchLine = (number: number, length: number, mark = '|'): string =>
  `${mark} #${number} brewed 5m 3s / brew #1 / `.padEnd(length, '.');

/** Three lines of `length` characters. */
const lines = (length: number, mark = '|'): string[] =>
  [12, 13, 14].map((number) => batchLine(number, length, mark));

/** The screen and the scrollback together, rows that hold text. */
const held = (screen: ReturnType<typeof tmuxScreen>): string[] =>
  [...screen.scrollback(), ...screen.visible()].filter((row) => row !== '');

/** Serve's live lines, under their separator, over a tmux screen `columns` wide and `height` high. */
const separatedLines = (columns: number, height?: number, env: Record<string, string> = {}) => {
  const screen = tmuxScreen(columns, height);
  const timers = cuedTimers();
  const lined = liveLinesTerminal(screen.stream, { TERM: 'xterm', ...env }, 'linux', timers);
  assert.ok(lined, 'a terminal is given');
  return { screen, terminal: separated(lined), timers };
};

/** A batch led by its number, with one attempt that runs. */
const batch = (number: number): LiveBatch => ({
  lead: () => [`#${number}`],
  running: [{ label: 'brew #1', ref: { batchId: `${number}-1`, stepId: 'brew', attempt: 1 } }],
  progressOf: () => undefined,
});

describe('serve: the separator between its history and its live lines (#2007)', () => {
  it('shows the separator between the last lasting line and the first live line', () => {
    const { screen, terminal, timers } = separatedLines(80);
    terminal.print('foedrum serve: #12 opened pull request #3');
    terminal.redraw(lines(60));
    timers.fire();
    assert.deepEqual(held(screen), [
      'foedrum serve: #12 opened pull request #3',
      '-'.repeat(79),
      ...lines(60),
    ]);
  });

  it('shows the separator once, below a lasting line printed while the live lines show', () => {
    const { screen, terminal, timers } = separatedLines(80);
    terminal.print('foedrum serve: started');
    timers.fire();
    terminal.redraw(lines(60));
    terminal.print('foedrum serve: #12 opened pull request #3');
    timers.fire();
    assert.deepEqual(held(screen), [
      'foedrum serve: started',
      'foedrum serve: #12 opened pull request #3',
      '-'.repeat(79),
      ...lines(60),
    ]);
  });

  it('takes the separator off with the live lines when they are cleared', () => {
    const { screen, terminal } = separatedLines(80);
    terminal.print('foedrum serve: stopping');
    terminal.redraw(lines(60));
    terminal.clear();
    assert.deepEqual(held(screen), ['foedrum serve: stopping']);
  });

  it('draws the separator as wide as the terminal less one, and again at the new width after a narrower resize, with no copy left', () => {
    const { screen, terminal } = separatedLines(185);
    terminal.onResize(() => terminal.redraw(lines(99, '/')));
    terminal.redraw(lines(130));
    assert.equal(held(screen)[0], '-'.repeat(184));
    screen.resize(100);
    assert.deepEqual(held(screen), ['-'.repeat(99), ...lines(99, '/')]);
  });

  it('draws the separator one short of 80 columns for a terminal that does not say its width', () => {
    assert.equal(separatorOf(['|'], undefined), '-'.repeat(79));
  });

  it('takes the separator off when the live lines are drawn as none', () => {
    const { screen, terminal, timers } = separatedLines(80);
    terminal.print('foedrum serve: #12 opened pull request #3');
    timers.fire();
    terminal.redraw(lines(60));
    assert.equal(held(screen)[1], '-'.repeat(79));
    terminal.redraw([]);
    assert.deepEqual(held(screen), ['foedrum serve: #12 opened pull request #3']);
  });

  it('draws the separator of box-drawing lines where the mark is braille', () => {
    const { screen, terminal } = separatedLines(80, 30, { LANG: 'en_US.UTF-8' });
    terminal.redraw(lines(60));
    assert.equal(held(screen)[0], '─'.repeat(79));
  });

  it('leaves the last row of the terminal free with the separator, so the count of more batches comes one batch earlier', async () => {
    const { screen, terminal } = separatedLines(80, 6);
    const live = createLiveLines({
      terminal,
      signal: new AbortController().signal,
      clock: () => t0,
      wait: async () => {},
      batches: () => [10, 11, 12, 13, 14, 15].map(batch),
    });
    await live.pause(1000);
    const rows = screen.visible();
    assert.equal(rows.length, 5, 'nothing reaches the last of the 6 rows');
    assert.equal(rows[0], '-'.repeat(79));
    assert.equal(rows[4]?.slice(1), ' and 3 more batches');
  });
});
