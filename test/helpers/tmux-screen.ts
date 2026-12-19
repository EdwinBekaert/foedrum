// A fake screen that does what tmux 3.5a was seen to do when its window gets narrower (#1993): the
// lines on it are rewrapped at the new width, the cursor stays on its screen row, the rows above
// the top of the screen go into a scrollback that the cursor cannot reach, and cursor-up stops at
// the top row. A terminal that keeps every rewrapped row on screen is `fakeRows` in
// test/unit/live-lines-terminal.test.ts.
// Its `scroll-on-clear` is on, as tmux's is by default: a clear below from the top left corner moves
// the rows that hold text into the scrollback.

import type { TerminalStream } from '../../src/cli/live-terminal.ts';

/** One row of the buffer: its text, and whether it goes on from the row above (a wrapped line). */
interface Row {
  text: string;
  wrapped: boolean;
}

/** The escapes a frame is made of, a carriage return, a line feed, and the text between them. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escapes are what it reads.
const WRITE_PARTS = /\u001b\[(\??)([\d;]*)([A-Za-z])|\r|\n|[^\u001b\r\n]+/g;

const blank = (): Row => ({ text: '', wrapped: false });

/**
 * A stream over a buffer of rows: the scrollback, then `height` rows of screen, `columns` wide.
 * The cursor has a column and a row; a line feed goes to the start of the next row and scrolls at
 * the bottom of the screen; text that passes the last column goes on in a wrapped row. A write
 * reads the escapes that move the cursor and clear, and throws on any other, so a test never passes
 * for an escape the screen ignored.
 */
export const tmuxScreen = (columns: number, rows = 30) => {
  let width = columns;
  let height = rows;
  let autowrap = true;
  let buffer: Row[] = [blank()];
  // The buffer index of the first row of the screen: the rows before it are the scrollback.
  let top = 0;
  // The cursor, its row as a buffer index.
  let row = 0;
  let column = 0;
  const handlers = new Set<() => void>();

  const at = (index: number): Row => {
    while (buffer.length <= index) buffer.push(blank());
    const found = buffer[index];
    if (found === undefined) throw new Error('a row of the buffer');
    return found;
  };
  const toRow = (index: number): void => {
    row = Math.min(Math.max(index, top), top + height - 1);
    at(row);
  };
  const scrollTo = (index: number): void => {
    at(index);
    if (index > top + height - 1) top = index - height + 1;
  };
  const lineFeed = (): void => {
    row += 1;
    scrollTo(row);
    column = 0;
  };
  const put = (char: string): void => {
    if (column >= width) {
      if (autowrap) {
        row += 1;
        scrollTo(row);
        at(row).wrapped = true;
        column = 0;
      } else {
        column = width - 1;
      }
    }
    const current = at(row);
    current.text =
      current.text.slice(0, column).padEnd(column) + char + current.text.slice(column + 1);
    column += 1;
  };
  const eraseRight = (): void => {
    const current = at(row);
    current.text = current.text.slice(0, column);
  };
  const eraseLeft = (): void => {
    const current = at(row);
    current.text =
      ' '.repeat(Math.min(column + 1, current.text.length)) + current.text.slice(column + 1);
  };
  // tmux's `scroll-on-clear`, on unless a person turns it off: a clear below from the top left
  // corner moves the rows of the screen that hold text into the scrollback.
  const scrollIntoHistory = (): void => {
    let used = 0;
    for (let i = top; i < top + height; i += 1) {
      if ((buffer[i]?.text ?? '') !== '') used = i - top + 1;
    }
    top += used;
    row = top;
    at(row);
  };
  const eraseDown = (): void => {
    if (column === 0 && row === top) scrollIntoHistory();
    eraseRight();
    buffer.length = row + 1;
  };
  const eraseUp = (): void => {
    for (let i = top; i < row; i += 1) at(i).text = '';
    eraseLeft();
  };
  const clearScreen = (): void => {
    for (let i = top; i < buffer.length; i += 1) at(i).text = '';
  };
  const clearScrollback = (): void => {
    buffer = buffer.slice(top);
    row -= top;
    top = 0;
  };

  /** Rewraps every line at `to` columns, the cursor staying on its screen row. */
  const reflow = (to: number): void => {
    const screenRow = row - top;
    const lines: { text: string; cursor: number | undefined }[] = [];
    let line: { text: string; cursor: number | undefined } | undefined;
    for (const [index, current] of buffer.entries()) {
      if (line === undefined || !current.wrapped) {
        line = { text: '', cursor: undefined };
        lines.push(line);
      }
      if (index === row) line.cursor = line.text.length + column;
      line.text += current.text;
    }
    const next: Row[] = [];
    let cursorRow = 0;
    let cursorColumn = 0;
    for (const wrapped of lines) {
      const start = next.length;
      const count = Math.max(1, Math.ceil(wrapped.text.length / to));
      for (let k = 0; k < count; k += 1) {
        next.push({ text: wrapped.text.slice(k * to, (k + 1) * to), wrapped: k > 0 });
      }
      if (wrapped.cursor !== undefined) {
        const k = Math.max(0, Math.ceil(wrapped.cursor / to) - 1);
        while (next.length <= start + k) next.push({ text: '', wrapped: true });
        cursorRow = start + k;
        cursorColumn = wrapped.cursor - k * to;
      }
    }
    buffer = next;
    width = to;
    row = cursorRow;
    column = cursorColumn;
    top = Math.max(0, row - screenRow);
  };

  const readEscape = (mode: string, params: string, code: string): void => {
    const numbers = params.split(';').map(Number);
    const count = numbers[0] || 1;
    if (mode === '?') {
      if (code === 'l' || code === 'h') {
        // Autowrap is the mode that changes what a write does; the others only change what shows.
        if (params === '7') autowrap = code === 'h';
        return;
      }
    } else if (code === 'A') {
      toRow(row - count);
    } else if (code === 'B') {
      toRow(row + count);
    } else if (code === 'C') {
      column = Math.min(width, column + count);
    } else if (code === 'D') {
      column = Math.max(0, column - count);
    } else if (code === 'G') {
      column = Math.min(width, count - 1);
    } else if (code === 'H') {
      toRow(top + (numbers[0] || 1) - 1);
      column = Math.min(width, (numbers[1] || 1) - 1);
    } else if (code === 'K') {
      const part = numbers[0] ?? 0;
      if (part === 0) eraseRight();
      else if (part === 1) eraseLeft();
      else at(row).text = '';
    } else if (code === 'J') {
      const part = numbers[0] ?? 0;
      if (part === 0) eraseDown();
      else if (part === 1) eraseUp();
      else if (part === 2) clearScreen();
      else clearScrollback();
    } else {
      throw new Error(`tmuxScreen does not read the escape ESC[${mode}${params}${code}`);
    }
    if (mode === '?') throw new Error(`tmuxScreen does not read the escape ESC[?${params}${code}`);
  };

  const stream: TerminalStream = {
    isTTY: true,
    columns,
    rows: height,
    on: (_event, handler) => {
      handlers.add(handler);
    },
    off: (_event, handler) => {
      handlers.delete(handler);
    },
    cursorTo: (x: number, y?: number) => {
      column = Math.min(width, Math.max(0, x));
      if (y !== undefined) toRow(top + y);
      return true;
    },
    moveCursor: (dx, dy) => {
      column = Math.min(width, Math.max(0, column + dx));
      toRow(row + dy);
      return true;
    },
    clearLine: (direction) => {
      if (direction === 1) eraseRight();
      else if (direction === -1) eraseLeft();
      else at(row).text = '';
      return true;
    },
    clearScreenDown: () => {
      eraseDown();
      return true;
    },
    write: (text) => {
      for (const [token, mode, params, code] of text.matchAll(WRITE_PARTS)) {
        if (code !== undefined && mode !== undefined && params !== undefined) {
          readEscape(mode, params, code);
        } else if (token === '\r') {
          column = 0;
        } else if (token === '\n') {
          lineFeed();
        } else {
          for (const char of token) put(char);
        }
      }
      return true;
    },
  };

  return {
    stream,
    handlers,
    /** Resizes the window to `to` columns: the lines are rewrapped, then the handlers are called. */
    resize: (to: number): void => {
      reflow(to);
      stream.columns = to;
      for (const handler of [...handlers]) handler();
    },
    /**
     * Makes the window `to` rows high, no lower than it is: the rows are added below and none come
     * back from the scrollback, so the cursor stays on its screen row. Then calls the handlers.
     */
    grow: (to: number): void => {
      height = to;
      stream.rows = to;
      for (const handler of [...handlers]) handler();
    },
    /** The rows that went above the top of the screen, which the cursor cannot reach. */
    scrollback: (): string[] => buffer.slice(0, top).map((current) => current.text),
    /** The rows of the screen, down to the last the buffer holds. */
    visible: (): string[] => buffer.slice(top, top + height).map((current) => current.text),
    /** The cursor on the screen. */
    cursor: () => ({ row: row - top, column }),
  };
};

/** A batch's live line, `length` characters long. */
export const batchLine = (number: number, length: number, mark = '|'): string =>
  `${mark} #${number} brewed 5m 3s / brew #1 / `.padEnd(length, '.');

/** Three batches' lines of `length` characters. */
export const batchLines = (length: number, mark = '|'): string[] =>
  [12, 13, 14].map((number) => batchLine(number, length, mark));

/** The screen and the scrollback together, rows that hold text. */
export const held = (screen: ReturnType<typeof tmuxScreen>): string[] =>
  [...screen.scrollback(), ...screen.visible()].filter((row) => row !== '');
