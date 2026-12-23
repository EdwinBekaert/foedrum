// The terminal `foedrum serve` keeps its live lines on (#1667): when it is given,
// what it does to the stream, which is Node's `tty.WriteStream`, and how a lasting line goes over
// the lines, a burst of them with one redraw after it (#1771). A fake stream records the calls, a fake
// screen keeps the rows and cued timers end a burst: no terminal is touched.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ASCII_MARKS,
  BRAILLE_MARKS,
  liveLinesTerminal,
  type TerminalStream,
} from '../../src/cli/live-terminal.ts';
import { cuedTimers } from '../helpers/load.ts';
import { tmuxScreen } from '../helpers/tmux-screen.ts';

/** The one write of a frame of `lines`, after going `up` screen rows to the first line before. */
const frame = (lines: readonly string[], up = 0): string =>
  `${up > 0 ? `\x1b[${up}A` : ''}\r${lines.map((line) => `${line}\x1b[K`).join('\n')}\x1b[J`;

/** The call the fake stream records for the one write of a frame. */
const frameCall = (lines: readonly string[], up = 0): string =>
  `write(${JSON.stringify(frame(lines, up))})`;

/** A stream that records each call, in order, and the resize handlers it holds. */
const fakeStream = (more: Partial<TerminalStream> = {}) => {
  const calls: string[] = [];
  const handlers = new Set<() => void>();
  const stream: TerminalStream = {
    isTTY: true,
    columns: 100,
    rows: 30,
    on: (_event, handler) => {
      handlers.add(handler);
    },
    off: (_event, handler) => {
      handlers.delete(handler);
    },
    cursorTo: (x) => {
      calls.push(`cursorTo(${x})`);
      return true;
    },
    moveCursor: (dx, dy) => {
      calls.push(`moveCursor(${dx}, ${dy})`);
      return true;
    },
    clearLine: (direction) => {
      calls.push(`clearLine(${direction})`);
      return true;
    },
    clearScreenDown: () => {
      calls.push('clearScreenDown()');
      return true;
    },
    write: (text) => {
      calls.push(`write(${JSON.stringify(text)})`);
      return true;
    },
    ...more,
  };
  return { stream, calls, handlers };
};

/** The parts of a write: an escape that moves up or clears, a carriage return, a line feed, text. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escapes are what it reads.
const WRITE_PARTS = /\u001b\[(\d*)([AKJ])|\r|\n|[^\u001b\r\n]+/g;

/**
 * A stream over a screen of rows, as a console keeps them: the cursor has a column and a row,
 * `write` overwrites from it and a line feed goes to the start of the next row, `clearLine(1)`
 * clears to the right of the cursor, `clearScreenDown` clears the rest of its row and every row
 * below. It keeps the screen as it shows after each call.
 */
const fakeRows = () => {
  const screen: string[] = [''];
  let column = 0;
  let row = 0;
  const shown: string[][] = [];
  const show = (): boolean => {
    shown.push([...screen]);
    return true;
  };
  const stream: TerminalStream = {
    isTTY: true,
    columns: 100,
    rows: 30,
    on: () => {},
    off: () => {},
    cursorTo: (x) => {
      column = x;
      return show();
    },
    moveCursor: (dx, dy) => {
      column = Math.max(0, column + dx);
      row = Math.max(0, row + dy);
      screen[row] ??= '';
      return show();
    },
    clearLine: (direction) => {
      const text = screen[row] ?? '';
      screen[row] =
        direction === 1 ? text.slice(0, column) : direction === 0 ? '' : text.slice(column);
      return show();
    },
    clearScreenDown: () => {
      screen[row] = (screen[row] ?? '').slice(0, column);
      screen.length = row + 1;
      return show();
    },
    // A frame's escapes as a console reads them: up `n` rows, clear to the right, clear below; a
    // carriage return goes to the line's start. The screen shows once the whole write is read.
    write: (text) => {
      for (const [token, count, code] of text.matchAll(WRITE_PARTS)) {
        if (code === 'A') {
          row = Math.max(0, row - Number(count || '1'));
        } else if (code === 'K') {
          screen[row] = (screen[row] ?? '').slice(0, column);
        } else if (code === 'J') {
          screen[row] = (screen[row] ?? '').slice(0, column);
          screen.length = row + 1;
        } else if (token === '\r') {
          column = 0;
        } else if (token === '\n') {
          row += 1;
          column = 0;
          screen[row] ??= '';
        } else {
          const current = screen[row] ?? '';
          screen[row] =
            current.slice(0, column).padEnd(column) + token + current.slice(column + token.length);
          column += token.length;
        }
      }
      return show();
    },
  };
  return { stream, shown, rows: () => [...screen], cursor: () => ({ row, column }) };
};

describe('liveLinesTerminal: when serve keeps live lines', () => {
  it('gives live lines on a TTY with TERM and CI unset, as on Windows', () => {
    assert.notEqual(liveLinesTerminal(fakeStream().stream, {}), undefined);
  });

  it('gives live lines on a TTY whose TERM is not dumb and whose CI is not set', () => {
    assert.notEqual(liveLinesTerminal(fakeStream().stream, { TERM: 'xterm-256color' }), undefined);
  });

  it('gives no live lines when standard output is not a TTY: a pipe, a log, a plugin session', () => {
    assert.equal(
      liveLinesTerminal(fakeStream({ isTTY: false }).stream, { TERM: 'xterm' }),
      undefined,
    );
    assert.equal(
      liveLinesTerminal(fakeStream({ isTTY: undefined }).stream, { TERM: 'xterm' }),
      undefined,
    );
  });

  it('gives no live lines when TERM is dumb', () => {
    assert.equal(liveLinesTerminal(fakeStream().stream, { TERM: 'dumb' }), undefined);
  });

  it('gives no live lines when CI is set', () => {
    assert.equal(liveLinesTerminal(fakeStream().stream, { TERM: 'xterm', CI: 'true' }), undefined);
  });

  it('gives the live lines the marks of its environment', () => {
    const { stream } = fakeStream();
    assert.equal(liveLinesTerminal(stream, { WT_SESSION: 'x' }, 'win32')?.marks, BRAILLE_MARKS);
    assert.equal(liveLinesTerminal(stream, {}, 'win32')?.marks, ASCII_MARKS);
  });
});

describe('liveLinesTerminal: what it does to the stream', () => {
  const terminalOf = (more: Partial<TerminalStream> = {}) => {
    const fake = fakeStream(more);
    const terminal = liveLinesTerminal(fake.stream, { TERM: 'xterm' });
    assert.ok(terminal, 'a terminal is given');
    return { ...fake, terminal };
  };

  it('reads the width and the height of the stream for the live lines each time, none while one is unknown', () => {
    const fake = fakeStream({ columns: 120, rows: 40 });
    const terminal = liveLinesTerminal(fake.stream, {});
    assert.equal(terminal?.columns(), 120);
    assert.equal(terminal?.rows(), 40);
    fake.stream.columns = 60;
    fake.stream.rows = 12;
    assert.equal(terminal?.columns(), 60);
    assert.equal(terminal?.rows(), 12);
    fake.stream.columns = undefined;
    fake.stream.rows = undefined;
    assert.equal(terminal?.columns(), undefined);
    assert.equal(terminal?.rows(), undefined);
  });

  it('calls the live lines handler when the stream is resized, until the returned function stops it', () => {
    const { terminal, handlers } = terminalOf();
    let resized = 0;
    const stop = terminal.onResize(() => {
      resized += 1;
    });
    assert.equal(handlers.size, 1);
    for (const handler of handlers) handler();
    assert.equal(resized, 1);
    stop();
    assert.equal(handlers.size, 0);
  });

  it('writes the first lines as lines in one write: each cleared to its right, a line feed between, never moving the cursor up', () => {
    const { terminal, calls } = terminalOf();
    terminal.redraw(['| #12 brewed 5s', '| #13 brewed 5s']);
    assert.deepEqual(calls, [frameCall(['| #12 brewed 5s', '| #13 brewed 5s'])]);
  });

  it('redraws in one write by going back up to the first line, then each line over the old one, with nothing cleared before the text (ADR 0188)', () => {
    const { terminal, calls } = terminalOf();
    terminal.redraw(['| a', '| b', '| c']);
    calls.length = 0;
    terminal.redraw(['/ a', '/ b', '/ c']);
    assert.deepEqual(calls, [frameCall(['/ a', '/ b', '/ c'], 2)]);
  });

  it('goes back up by the screen rows the lines before take at the width now, on a terminal that rewraps them when it gets narrower and keeps every row on screen (ADR 0189)', () => {
    const { terminal, calls, stream } = terminalOf({ columns: 100 });
    terminal.redraw(['x'.repeat(50), '', 'y'.repeat(40)]);
    stream.columns = 20;
    calls.length = 0;
    terminal.redraw(['z']);
    // 50 characters take three rows of 20, an empty line one, 40 take two.
    assert.deepEqual(calls, [frameCall(['z'], 5)]);
  });

  it('leaves nothing of more lines behind fewer, and never shows a blank screen between two draws', () => {
    const screen = fakeRows();
    const terminal = liveLinesTerminal(screen.stream, {});
    assert.ok(terminal, 'a terminal is given');
    terminal.redraw([
      '| #12 brewed 5s / brew #1 / 5s / turn 14',
      '| #13 brewed 5s',
      '| #14 brewed 5s',
    ]);
    screen.shown.length = 0;
    terminal.redraw(['/ waiting for work']);
    assert.deepEqual(screen.rows(), ['/ waiting for work']);
    assert.ok(
      screen.shown.every((frame) => frame.some((row) => row !== '') && frame[0] !== ''),
      `a blank frame: ${JSON.stringify(screen.shown)}`,
    );
  });

  it('draws more lines over fewer', () => {
    const screen = fakeRows();
    const terminal = liveLinesTerminal(screen.stream, {});
    assert.ok(terminal, 'a terminal is given');
    terminal.redraw(['| waiting for work']);
    terminal.redraw(['/ #12', '/ #13', '/ #14']);
    assert.deepEqual(screen.rows(), ['/ #12', '/ #13', '/ #14']);
  });

  it('clears every line it drew, and leaves the cursor at the start of the first', () => {
    const screen = fakeRows();
    const terminal = liveLinesTerminal(screen.stream, {});
    assert.ok(terminal, 'a terminal is given');
    terminal.redraw(['| #12', '| #13', '| #14']);
    terminal.clear();
    assert.deepEqual(screen.rows(), ['']);
    assert.deepEqual(screen.cursor(), { row: 0, column: 0 });
  });

  it('goes back up by the screen rows of the lines at the width now to clear them', () => {
    const { terminal, calls, stream } = terminalOf({ columns: 100 });
    terminal.redraw(['x'.repeat(50), 'b']);
    stream.columns = 20;
    calls.length = 0;
    terminal.clear();
    // 50 characters take three rows of 20, and 'b' one.
    assert.equal(calls[0], 'moveCursor(0, -3)');
  });

  it('prints a lasting line above the lines: clears them, writes the line, and draws them again once its burst is over', () => {
    const screen = fakeRows();
    const timers = cuedTimers();
    const terminal = liveLinesTerminal(screen.stream, {}, 'linux', timers);
    assert.ok(terminal, 'a terminal is given');
    terminal.redraw(['| #12 brewed 5s', '| #13 brewed 5s']);
    terminal.print('foedrum serve: #14 opened pull request #3');
    assert.deepEqual(screen.rows(), ['foedrum serve: #14 opened pull request #3', '']);
    timers.fire();
    assert.deepEqual(screen.rows(), [
      'foedrum serve: #14 opened pull request #3',
      '| #12 brewed 5s',
      '| #13 brewed 5s',
    ]);
  });

  it('draws over the lines it drew again, in place, after a lasting line', () => {
    const screen = fakeRows();
    const timers = cuedTimers();
    const terminal = liveLinesTerminal(screen.stream, {}, 'linux', timers);
    assert.ok(terminal, 'a terminal is given');
    terminal.redraw(['| #12', '| #13']);
    terminal.print('first');
    terminal.redraw(['/ #12', '/ #13']);
    timers.fire();
    terminal.print('second');
    terminal.redraw(['- #12']);
    timers.fire();
    assert.deepEqual(screen.rows(), ['first', 'second', '- #12']);
  });

  it('prints a lasting line alone when no lines are on screen, also once they were cleared', () => {
    const { terminal, calls } = terminalOf();
    terminal.print('first');
    terminal.redraw(['| #12', '| #13']);
    terminal.clear();
    calls.length = 0;
    terminal.print('second');
    assert.deepEqual(calls, ['write("second\\n")']);
  });
});

describe('liveLinesTerminal: tmux gets narrower and pushes the first rows of the lines into its scrollback (#1993)', () => {
  const numbers = [12, 13, 14];
  /** A batch's live line, `length` characters long. */
  const batchLine = (number: number, length: number, mark = '|'): string =>
    `${mark} #${number} brewed 5m 3s / brew #1 / `.padEnd(length, '.');
  /** The three lines at 185 columns: about 130 characters each, as the recipe column makes them. */
  const wide = (mark = '|'): string[] => numbers.map((number) => batchLine(number, 130, mark));
  /** The three lines cut to the width less one, as the live lines fit them to `columns`. */
  const fitted = (columns: number): string[] =>
    numbers.map((number) => batchLine(number, columns - 1, '/'));
  /** Every row of the scrollback and the screen that holds text. */
  const held = (screen: ReturnType<typeof tmuxScreen>): string[] =>
    [...screen.scrollback(), ...screen.visible()].filter((row) => row !== '');

  const started = () => {
    const screen = tmuxScreen(185);
    const timers = cuedTimers();
    const terminal = liveLinesTerminal(screen.stream, { TERM: 'xterm' }, 'linux', timers);
    assert.ok(terminal, 'a terminal is given');
    terminal.redraw(wide());
    return { screen, timers, terminal };
  };

  it('leaves no copy of the live lines when tmux gets narrower and pushes their first rows into the scrollback', () => {
    const { screen, terminal } = started();
    screen.resize(100);
    terminal.redraw(fitted(100));
    assert.deepEqual(held(screen), fitted(100));
  });

  it('leaves no copy of the live lines when tmux gets narrower, and wider again', () => {
    const { screen, terminal } = started();
    screen.resize(100);
    terminal.redraw(fitted(100));
    screen.resize(185);
    terminal.redraw(wide('/'));
    assert.deepEqual(held(screen), wide('/'));
  });

  it('leaves no copy of the live lines when they are cleared to stop after tmux got narrower', () => {
    const { screen, terminal } = started();
    screen.resize(100);
    terminal.redraw(fitted(100));
    terminal.clear();
    assert.deepEqual(held(screen), []);
  });

  it('leaves no copy of the lines left at the top when tmux gets wider again before they are cleared', () => {
    const { screen, terminal } = started();
    screen.resize(100);
    // Drawn still wrapped, so the rows they were drawn with say they end lower once it is wider.
    terminal.redraw(wide('/'));
    screen.resize(185);
    terminal.clear();
    assert.deepEqual(held(screen), []);
  });

  it('leaves no copy of the live lines when a lasting line is printed after tmux got narrower', () => {
    const { screen, terminal, timers } = started();
    const lasting = 'foedrum serve: #14 opened pull request #3';
    screen.resize(100);
    terminal.redraw(fitted(100));
    terminal.clear();
    terminal.print(lasting);
    terminal.redraw(fitted(100));
    timers.fire();
    assert.deepEqual(held(screen), [lasting, ...fitted(100)]);
  });

  it('redraws the lines in place at a steady width, with nothing in the scrollback', () => {
    const { screen, terminal } = started();
    terminal.redraw(wide('/'));
    terminal.redraw(wide('-'));
    assert.deepEqual(screen.scrollback(), []);
    assert.deepEqual(held(screen), wide('-'));
  });

  it('redraws the lines in place when the window gets narrower and no line wraps', () => {
    const { screen, terminal } = started();
    screen.resize(140);
    terminal.redraw(wide('/'));
    assert.deepEqual(screen.scrollback(), []);
    assert.deepEqual(held(screen), wide('/'));
  });
});

describe('liveLinesTerminal: a burst of lasting lines redraws the lines once (#1771)', () => {
  const terminalOf = () => {
    const fake = fakeStream();
    const timers = cuedTimers();
    const terminal = liveLinesTerminal(fake.stream, { TERM: 'xterm' }, 'linux', timers);
    assert.ok(terminal, 'a terminal is given');
    return { ...fake, timers, terminal };
  };
  const lines = ['| #12 brewed 5s', '| #13 brewed 5s'];
  const clearOfTwo = ['moveCursor(0, -1)', 'cursorTo(0)', 'clearScreenDown()'];
  /** The clear of two lines that may start at row 0: from the second column, then the first row. */
  const clearOfTwoAtTop = [
    'moveCursor(0, -1)',
    'cursorTo(0)',
    'moveCursor(1, 0)',
    'clearScreenDown()',
    'cursorTo(0)',
    'clearLine(1)',
  ];
  const five = ['one', 'two', 'three', 'four', 'five'];
  const written = (line: string): string => `write(${JSON.stringify(`${line}\n`)})`;

  it('clears the lines once and draws them once for five lasting lines in a burst', () => {
    const { terminal, calls, timers } = terminalOf();
    terminal.redraw(lines);
    calls.length = 0;
    for (const line of five) terminal.print(line);
    timers.fire();
    assert.deepEqual(calls, [...clearOfTwoAtTop, ...five.map(written), frameCall(lines)]);
  });

  it('clears the lines once and draws them once for five lasting lines that each clear, print and redraw, as serve does', () => {
    const { terminal, calls, timers } = terminalOf();
    terminal.redraw(lines);
    calls.length = 0;
    for (const line of five) {
      terminal.clear();
      terminal.print(line);
      terminal.redraw(lines);
    }
    timers.fire();
    assert.deepEqual(calls, [...clearOfTwoAtTop, ...five.map(written), frameCall(lines)]);
  });

  it('gives a lasting line after the burst is over a clear and a redraw of its own', () => {
    const { terminal, calls, timers } = terminalOf();
    terminal.redraw(lines);
    terminal.print('first');
    timers.fire();
    calls.length = 0;
    terminal.print('second');
    timers.fire();
    assert.deepEqual(calls, [...clearOfTwo, written('second'), frameCall(lines)]);
  });

  it('draws the lines the timer asks for while a burst is pending once, when the burst is over', () => {
    const { terminal, calls, timers } = terminalOf();
    terminal.redraw(lines);
    terminal.print('lasting');
    calls.length = 0;
    terminal.redraw(['/ #12 brewed 6s', '/ #13 brewed 6s']);
    terminal.redraw(['- #12 brewed 6s', '- #13 brewed 6s']);
    assert.deepEqual(calls, []);
    timers.fire();
    assert.deepEqual(calls, [frameCall(['- #12 brewed 6s', '- #13 brewed 6s'])]);
  });

  it('draws nothing once the lines are cleared to stop, though a burst was pending', () => {
    const { terminal, calls, timers } = terminalOf();
    terminal.redraw(lines);
    terminal.print('lasting');
    terminal.redraw(lines);
    terminal.clear();
    calls.length = 0;
    timers.fire();
    assert.deepEqual(calls, []);
  });

  it('draws at once again once the burst is over', () => {
    const { terminal, calls, timers } = terminalOf();
    terminal.redraw(lines);
    terminal.print('lasting');
    timers.fire();
    calls.length = 0;
    terminal.redraw(['/ #12 brewed 6s', '/ #13 brewed 6s']);
    assert.deepEqual(calls, [frameCall(['/ #12 brewed 6s', '/ #13 brewed 6s'], 1)]);
  });
});
