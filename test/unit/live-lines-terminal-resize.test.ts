// What serve's live lines do when their window gets narrower (#1993), beyond the lines the screen
// holds: when the scrollback is cleared, in which write, and which resize handlers stay on the
// stream. The tmux screen model is test/helpers/tmux-screen.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { liveLinesTerminal } from '../../src/cli/live-terminal.ts';
import { cuedTimers } from '../helpers/load.ts';
import { tmuxScreen } from '../helpers/tmux-screen.ts';

const CLEAR_SCROLLBACK = '\x1b[3J';

/** A batch's live line, `length` characters long. */
const batchLine = (number: number, length: number, mark = '|'): string =>
  `${mark} #${number} brewed 5m 3s / brew #1 / `.padEnd(length, '.');

/** Three lines of `length` characters. */
const lines = (length: number, mark = '|'): string[] =>
  [12, 13, 14].map((number) => batchLine(number, length, mark));

/** The screen and the scrollback together, rows that hold text. */
const held = (screen: ReturnType<typeof tmuxScreen>): string[] =>
  [...screen.scrollback(), ...screen.visible()].filter((row) => row !== '');

const started = (columns = 185, length = 130) => {
  const screen = tmuxScreen(columns);
  const writes: string[] = [];
  const write = screen.stream.write;
  screen.stream.write = (text) => {
    writes.push(text);
    return write(text);
  };
  const timers = cuedTimers();
  const terminal = liveLinesTerminal(screen.stream, { TERM: 'xterm' }, 'linux', timers);
  assert.ok(terminal, 'a terminal is given');
  terminal.redraw(lines(length));
  writes.length = 0;
  return { screen, terminal, timers, writes };
};

describe('liveLinesTerminal: the scrollback a narrower window pushed rows into (#1993)', () => {
  it('clears the scrollback in the write of the frame when the lines take more rows at the new width', () => {
    const { screen, terminal, writes } = started();
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    assert.deepEqual(writes, [
      `${CLEAR_SCROLLBACK}\x1b[5A\r${lines(99, '/')
        .map((line) => `${line}\x1b[K`)
        .join('\n')}\x1b[J`,
    ]);
  });

  it('leaves the scrollback alone when the window gets narrower and the lines take no more rows', () => {
    const { screen, terminal, writes } = started();
    screen.resize(140);
    terminal.redraw(lines(130, '/'));
    assert.deepEqual(writes, [
      `\x1b[2A\r${lines(130, '/')
        .map((line) => `${line}\x1b[K`)
        .join('\n')}\x1b[J`,
    ]);
  });

  it('clears the scrollback once, not again at a frame after it', () => {
    const { screen, terminal, writes } = started();
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    writes.length = 0;
    terminal.redraw(lines(99, '-'));
    assert.deepEqual(
      writes.filter((text) => text.includes(CLEAR_SCROLLBACK)),
      [],
    );
  });

  it('clears the scrollback while the lines are taken off, before any frame draws them again', () => {
    const { screen, terminal, writes } = started();
    screen.resize(100);
    terminal.clear();
    assert.deepEqual(held(screen), []);
    assert.deepEqual(writes, [CLEAR_SCROLLBACK]);
  });

  it('leaves no copy of the live lines when a lasting line is printed right after tmux got narrower', () => {
    const { screen, terminal, timers } = started();
    const lasting = 'foedrum serve: #14 opened pull request #3';
    screen.resize(100);
    terminal.print(lasting);
    assert.deepEqual(held(screen), [lasting]);
    terminal.redraw(lines(99, '/'));
    timers.fire();
    assert.deepEqual(held(screen), [lasting, ...lines(99, '/')]);
  });

  it('keeps the lasting lines that went into the scrollback when the lines are drawn again after the clear for a narrower window', () => {
    const { screen, terminal, timers } = started();
    const lasting = Array.from(
      { length: 40 },
      (_, index) => `foedrum serve: #${index + 100} opened pull request`,
    );
    screen.resize(100);
    terminal.print(lasting[0] ?? '');
    terminal.redraw(lines(99, '/'));
    for (const line of lasting.slice(1)) terminal.print(line);
    assert.ok(screen.scrollback().length > 0, 'the lasting lines went above the screen');
    timers.fire();
    assert.deepEqual(held(screen), [...lasting, ...lines(99, '/')]);
  });

  it('clears the scrollback against the width the lines were drawn at last, not the width they were first drawn at', () => {
    const { screen, terminal } = started(100, 99);
    screen.resize(185);
    terminal.redraw(lines(150));
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    assert.deepEqual(held(screen), lines(99, '/'));
  });

  it('clears the scrollback of a window that got narrower and wider again before the lines were drawn', () => {
    const { screen, terminal, writes } = started();
    screen.resize(100);
    screen.resize(185);
    terminal.redraw(lines(130, '/'));
    assert.equal(writes.length, 1);
    assert.ok(writes[0]?.startsWith(CLEAR_SCROLLBACK));
  });
});

describe('liveLinesTerminal: the resize handlers on the stream (#1993)', () => {
  it('has the lines know the window got narrower before a handler that draws them again runs', () => {
    const { screen, terminal } = started();
    terminal.onResize(() => {
      terminal.redraw(lines(99, '/'));
    });
    screen.resize(100);
    assert.deepEqual(held(screen), lines(99, '/'));
  });

  it('keeps its one listener on the stream while a handler is left, and drops it with the last', () => {
    const screen = tmuxScreen(185);
    const terminal = liveLinesTerminal(screen.stream, { TERM: 'xterm' });
    assert.ok(terminal, 'a terminal is given');
    const called: string[] = [];
    const stopFirst = terminal.onResize(() => called.push('first'));
    const stopSecond = terminal.onResize(() => called.push('second'));
    assert.equal(screen.handlers.size, 1);
    stopFirst();
    assert.equal(screen.handlers.size, 1);
    screen.resize(100);
    assert.deepEqual(called, ['second']);
    stopSecond();
    assert.equal(screen.handlers.size, 0);
  });

  it('listens again to a resize when it draws after its last handler stopped', () => {
    const screen = tmuxScreen(185);
    const terminal = liveLinesTerminal(screen.stream, { TERM: 'xterm' });
    assert.ok(terminal, 'a terminal is given');
    terminal.onResize(() => {})();
    terminal.redraw(lines(130));
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    assert.deepEqual(held(screen), lines(99, '/'));
  });
});
