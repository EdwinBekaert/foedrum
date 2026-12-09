// The terminal `foedrum serve` keeps its live lines on (#1667, amending ADR 0427): when it is given,
// what it does to the stream, which is Node's `tty.WriteStream`, and how a lasting line goes over
// the lines. A fake stream records the calls and a fake screen keeps the rows: no terminal is touched.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ASCII_MARKS,
  BRAILLE_MARKS,
  liveLinesTerminal,
  type TerminalStream,
} from '../../src/cli/live-terminal.ts';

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
    write: (text) => {
      text.split('\n').forEach((part, i) => {
        if (i > 0) {
          row += 1;
          column = 0;
          screen[row] ??= '';
        }
        const current = screen[row] ?? '';
        screen[row] =
          current.slice(0, column).padEnd(column) + part + current.slice(column + part.length);
        column += part.length;
      });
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

  it('writes the first lines as lines: each then clearLine(1), a line feed between, never moving the cursor up', () => {
    const { terminal, calls } = terminalOf();
    terminal.redraw(['| #12 brewed 5s', '| #13 brewed 5s']);
    assert.deepEqual(
      calls.filter((call) => call !== 'cursorTo(0)'),
      [
        'write("| #12 brewed 5s")',
        'clearLine(1)',
        'write("\\n")',
        'write("| #13 brewed 5s")',
        'clearLine(1)',
        'clearScreenDown()',
      ],
    );
  });

  it('redraws by going back up to the first line, then each line over the old one, with nothing cleared before the text (ADR 0188)', () => {
    const { terminal, calls } = terminalOf();
    terminal.redraw(['| a', '| b', '| c']);
    calls.length = 0;
    terminal.redraw(['/ a', '/ b', '/ c']);
    assert.deepEqual(calls, [
      'moveCursor(0, -2)',
      'cursorTo(0)',
      'write("/ a")',
      'clearLine(1)',
      'write("\\n")',
      'write("/ b")',
      'clearLine(1)',
      'write("\\n")',
      'write("/ c")',
      'clearLine(1)',
      'clearScreenDown()',
    ]);
  });

  it('goes back up by the screen rows the lines before take at the width now, as a terminal rewraps them when it gets narrower (ADR 0189)', () => {
    const { terminal, calls, stream } = terminalOf({ columns: 100 });
    terminal.redraw(['x'.repeat(50), '', 'y'.repeat(40)]);
    stream.columns = 20;
    calls.length = 0;
    terminal.redraw(['z']);
    // 50 characters take three rows of 20, an empty line one, 40 take two.
    assert.equal(calls[0], 'moveCursor(0, -5)');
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

  it('prints a lasting line above the lines: clears them, writes the line, and draws them again', () => {
    const screen = fakeRows();
    const terminal = liveLinesTerminal(screen.stream, {});
    assert.ok(terminal, 'a terminal is given');
    terminal.redraw(['| #12 brewed 5s', '| #13 brewed 5s']);
    terminal.print('foedrum serve: #14 opened pull request #3');
    assert.deepEqual(screen.rows(), [
      'foedrum serve: #14 opened pull request #3',
      '| #12 brewed 5s',
      '| #13 brewed 5s',
    ]);
  });

  it('draws over the lines it drew again, in place, after a lasting line', () => {
    const screen = fakeRows();
    const terminal = liveLinesTerminal(screen.stream, {});
    assert.ok(terminal, 'a terminal is given');
    terminal.redraw(['| #12', '| #13']);
    terminal.print('first');
    terminal.redraw(['/ #12', '/ #13']);
    terminal.print('second');
    terminal.redraw(['- #12']);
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
