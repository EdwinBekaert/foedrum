// The separator `foedrum serve` draws between its history and its live lines (#2007): part of the
// lines' frame on the tmux screen model of test/helpers/tmux-screen.ts, so it goes, comes back and
// rewraps with them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLiveLines, type LiveBatch } from '../../src/cli/live-line.ts';
import {
  liveLinesTerminal,
  separated,
  separatorOf,
  tmuxHintOf,
} from '../../src/cli/live-terminal.ts';
import { cuedTimers } from '../helpers/load.ts';
import { t0 } from '../helpers/serve-fixture.ts';
import { held, batchLines as lines, tmuxScreen } from '../helpers/tmux-screen.ts';

/** Serve's live lines, under their separator, over a tmux screen `columns` wide and `height` high. */
const separatedLines = (
  columns: number,
  height?: number,
  env: Record<string, string> = {},
  hint?: string,
) => {
  const screen = tmuxScreen(columns, height);
  const timers = cuedTimers();
  const lined = liveLinesTerminal(screen.stream, { TERM: 'xterm', ...env }, 'linux', timers);
  assert.ok(lined, 'a terminal is given');
  return { screen, terminal: separated(lined, hint), timers };
};

/** The hint serve gives the separator inside tmux, with tmux's default prefix. */
const HINT = 'Ctrl+C stops serve · Ctrl+B D leaves it running';

/** The columns the hint takes with a space on each side: it needs two rule characters beyond them. */
const HINT_WIDTH = HINT.length + 2;

/** `hint` in a rule `width` wide: the extra character of an odd remainder on the right. */
const ruled = (width: number, hint: string, rule = '─'): string => {
  const rest = width - hint.length - 2;
  const left = Math.floor(rest / 2);
  return `${rule.repeat(left)} ${hint} ${rule.repeat(rest - left)}`;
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

  it('draws an empty separator for a terminal that says it is 0 columns wide', () => {
    assert.equal(separatorOf(['|'], 0), '');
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

describe('serve: the separator carries how to stop serve inside tmux', () => {
  const UTF8 = { LANG: 'en_US.UTF-8' };

  it('the separator carries the hint inside tmux', () => {
    const { screen, terminal } = separatedLines(80, 30, UTF8, HINT);
    terminal.redraw(lines(60));
    assert.deepEqual(held(screen), [ruled(79, HINT), ...lines(60)]);
    assert.equal(held(screen)[0], `${'─'.repeat(15)} ${HINT} ${'─'.repeat(15)}`);
  });

  it('the separator stays a plain rule outside tmux: regression test', () => {
    const { screen, terminal } = separatedLines(80, 30, UTF8);
    terminal.redraw(lines(60));
    assert.deepEqual(held(screen), ['─'.repeat(79), ...lines(60)]);
  });

  it('puts the extra character of an odd remainder on the right of the hint', () => {
    assert.equal(separatorOf(['⣾'], 81, HINT), `${'─'.repeat(15)} ${HINT} ${'─'.repeat(16)}`);
  });

  it('draws the hint with the width less one as its rule, as the plain rule is', () => {
    assert.equal(separatorOf(['⣾'], 100, HINT), ruled(99, HINT));
  });

  it('the separator is a plain rule when the window is too narrow for the hint', () => {
    // One column short of the least that holds the hint with two rule characters on each side.
    const narrow = HINT_WIDTH + 4;
    assert.equal(separatorOf(['⣾'], narrow, HINT), '─'.repeat(narrow - 1));
    const { screen, terminal } = separatedLines(narrow, 30, UTF8, HINT);
    terminal.redraw(lines(narrow - 2));
    assert.equal(held(screen)[0], '─'.repeat(narrow - 1));
  });

  it('keeps the hint with two rule characters on each side in the narrowest window that holds it', () => {
    const exact = HINT_WIDTH + 4;
    assert.equal(separatorOf(['⣾'], exact + 1, HINT), `── ${HINT} ──`);
  });

  it('draws the hint again at the new width after a resize that leaves room for it', () => {
    const { screen, terminal } = separatedLines(120, 30, UTF8, HINT);
    terminal.onResize(() => terminal.redraw(lines(79, '/')));
    terminal.redraw(lines(100));
    assert.equal(held(screen)[0], ruled(119, HINT));
    screen.resize(80);
    assert.deepEqual(held(screen), [ruled(79, HINT), ...lines(79, '/')]);
  });

  it('draws a plain rule again after a resize to a window too narrow for the hint', () => {
    const { screen, terminal } = separatedLines(120, 30, UTF8, HINT);
    terminal.onResize(() => terminal.redraw(lines(40, '/')));
    terminal.redraw(lines(100));
    assert.equal(held(screen)[0], ruled(119, HINT));
    screen.resize(50);
    assert.deepEqual(held(screen), ['─'.repeat(49), ...lines(40, '/')]);
  });

  it('draws the hint again after a resize from a window too narrow for it to one that holds it', () => {
    const { screen, terminal } = separatedLines(40, 30, UTF8, HINT);
    terminal.onResize(() => terminal.redraw(lines(39, '/')));
    terminal.redraw(lines(39));
    assert.equal(held(screen)[0], '─'.repeat(39));
    screen.resize(100);
    assert.equal(held(screen)[0], ruled(99, HINT));
  });

  it('draws the hint with `-` as its rule and for its dot where the marks are ASCII', () => {
    const ascii = HINT.replace('·', '-');
    assert.equal(separatorOf(['|', '/', '-', '\\'], 80, HINT), ruled(79, ascii, '-'));
    const { screen, terminal } = separatedLines(80, 30, {}, HINT);
    terminal.redraw(lines(60));
    assert.equal(held(screen)[0], ruled(79, ascii, '-'));
    assert.ok(!held(screen)[0]?.includes('·'), 'no dot of a font that may lack it');
  });

  it('takes the hint off with the live lines when they are cleared', () => {
    const { screen, terminal, timers } = separatedLines(80, 30, UTF8, HINT);
    terminal.print('foedrum serve: stopping');
    timers.fire();
    terminal.redraw(lines(60));
    assert.equal(held(screen)[1], ruled(79, HINT));
    terminal.clear();
    assert.deepEqual(held(screen), ['foedrum serve: stopping']);
  });

  it('takes a row of the height with the hint, as the plain rule does', async () => {
    const { screen, terminal } = separatedLines(80, 6, UTF8, HINT);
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
    assert.equal(rows[0], ruled(79, HINT));
    assert.equal(rows[4]?.slice(1), ' and 3 more batches');
  });
});

describe('serve: the hint tmux shows for its prefix key', () => {
  it('names the prefix tmux reports in the words of the hint', () => {
    assert.equal(tmuxHintOf('C-a'), 'Ctrl+C stops serve · Ctrl+A D leaves it running');
  });

  it('names the default prefix C-b as Ctrl+B', () => {
    assert.equal(tmuxHintOf('C-b'), HINT);
  });

  it('names any C-<letter> prefix the same way', () => {
    assert.equal(tmuxHintOf('C-z'), 'Ctrl+C stops serve · Ctrl+Z D leaves it running');
  });

  it('falls back to Ctrl+B for a prefix that is no C-<letter> key', () => {
    for (const prefix of ['', 'None', 'M-a', 'C-Space', 'C-bb', 'C-1', 'garbage output']) {
      assert.equal(tmuxHintOf(prefix), HINT, JSON.stringify(prefix));
    }
  });
});
