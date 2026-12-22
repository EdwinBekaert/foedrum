// The terminals `foedrum brew` keeps a live line on and `foedrum serve` keeps its live lines on:
// Node's `tty.WriteStream` behind `LiveTerminal` and `LiveLinesTerminal`, given only when standard
// output is a TTY, `TERM` is not `dumb` and `CI` is not set.

import { realTimers, type Timers } from '../platform/processes.ts';
import type { LiveLinesTerminal, LiveTerminal } from './serve.ts';

/** The part of `tty.WriteStream` the live line and the board use. */
export interface TerminalStream {
  isTTY?: boolean | undefined;
  columns?: number | undefined;
  rows?: number | undefined;
  on(event: 'resize', handler: () => void): unknown;
  off(event: 'resize', handler: () => void): unknown;
  cursorTo(x: number): boolean;
  moveCursor(dx: number, dy: number): boolean;
  clearLine(direction: -1 | 0 | 1): boolean;
  clearScreenDown(): boolean;
  write(text: string): boolean;
}

/** The terminal `foedrum status --watch` keeps a board of lines on. */
export interface BoardTerminal {
  /** The terminal's width in characters, when it is known. */
  columns: () => number | undefined;
  /** The terminal's height in lines, when it is known. */
  rows: () => number | undefined;
  /** Calls `handler` when the terminal is resized; the returned function stops it. */
  onResize: (handler: () => void) => () => void;
  /** Draws `lines` as the board: as new lines the first time, then in place over the last board. */
  redraw: (lines: readonly string[]) => void;
  /** Ends the board: leaves the last one on screen and moves to a new line. */
  finish: () => void;
}

/**
 * Moves the cursor from the end of the last of the `shown` lines on screen to the start of the
 * first. A terminal that got narrower has rewrapped them, so the way up counts the screen rows each
 * takes at the width now. That is right for a terminal that keeps every rewrapped row on screen; one
 * that keeps the cursor on its screen row (tmux) pushes the rows above the screen into its
 * scrollback, out of reach of the cursor, and `liveLinesTerminal` clears them.
 */
const backUp = (stream: TerminalStream, shown: readonly string[]): void => {
  const up = rowsUp(stream.columns, shown);
  if (up > 0) stream.moveCursor(0, -up);
  stream.cursorTo(0);
};

/** The screen rows from the last of the `shown` lines up to the first, at the width `width` now. */
const rowsUp = (width: number | undefined, shown: readonly string[]): number =>
  Math.max(
    0,
    shown.reduce(
      (sum, line) =>
        sum + (width === undefined || width < 1 ? 1 : Math.max(1, Math.ceil(line.length / width))),
      0,
    ) - 1,
  );

/**
 * `drawOver`'s moves and clears as the escapes a terminal reads, in one string: written at once, a
 * frame never shows half drawn (#1771).
 */
const frameOver = (
  width: number | undefined,
  shown: readonly string[],
  lines: readonly string[],
): string => {
  const up = rowsUp(width, shown);
  return `${up > 0 ? `\x1b[${up}A` : ''}\r${lines.map((line) => `${line}\x1b[K`).join('\n')}\x1b[J`;
};

/** The escape that clears the scrollback: the rows a terminal pushed above its screen. */
const CLEAR_SCROLLBACK = '\x1b[3J';

/** How long a burst of lasting lines lasts: the lines are drawn again once, when it is over. */
const BURST_MS = 50;

/**
 * Draws `lines` over the `shown` ones: back up to the first, then each line over the old one with
 * what is left to its right cleared, and everything below the last: never a blank frame between two
 * draws.
 */
const drawOver = (
  stream: TerminalStream,
  shown: readonly string[],
  lines: readonly string[],
): void => {
  backUp(stream, shown);
  lines.forEach((line, i) => {
    if (i > 0) stream.write('\n');
    stream.write(line);
    stream.clearLine(1);
  });
  stream.clearScreenDown();
};

/** Whether `stream` in `env` is a terminal that takes a live line: the rule at the top. */
const takesLive = (
  stream: TerminalStream,
  env: Readonly<Record<string, string | undefined>>,
): boolean => stream.isTTY === true && env.TERM !== 'dumb' && env.CI === undefined;

/** Calls `handler` when `stream` is resized; the returned function stops it. */
const resizing =
  (stream: TerminalStream) =>
  (handler: () => void): (() => void) => {
    stream.on('resize', handler);
    return () => {
      stream.off('resize', handler);
    };
  };

/** The board terminal over `stream` when the rule above holds in `env`, else none. */
export const boardTerminal = (
  stream: TerminalStream,
  env: Readonly<Record<string, string | undefined>>,
): BoardTerminal | undefined => {
  if (!takesLive(stream, env)) return undefined;
  // The lines of the board on screen now: the cursor rests at the end of the last one.
  let shown: readonly string[] = [];
  return {
    columns: () => stream.columns,
    rows: () => stream.rows,
    onResize: resizing(stream),
    redraw: (lines) => {
      drawOver(stream, shown, lines);
      shown = lines;
    },
    finish: () => {
      stream.write('\n');
    },
  };
};

/** The frames of `gh`'s moving mark. */
export const BRAILLE_MARKS: readonly string[] = [...'⣾⣽⣻⢿⡿⣟⣯⣷'];

/** The frames of the moving mark on a terminal not known to show `gh`'s. */
export const ASCII_MARKS: readonly string[] = ['|', '/', '-', '\\'];

/** The frames this terminal shows properly. */
export const marksOf = (
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): readonly string[] => {
  // A Windows console's font decides, and only these two terminals say they can fall back to one.
  if (platform === 'win32') {
    return env.WT_SESSION !== undefined || env.TERM_PROGRAM === 'vscode'
      ? BRAILLE_MARKS
      : ASCII_MARKS;
  }
  // The first of them that is set and not empty names the locale, as the C library reads them; in
  // any other than UTF-8 a frame would show as three characters and wrap a full line. The Linux
  // console's font has no braille.
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || '';
  return env.TERM !== 'linux' && /utf-?8/i.test(locale) ? BRAILLE_MARKS : ASCII_MARKS;
};

/** The live terminal, and the way every lasting line reaches it. */
export interface StdoutTerminal extends LiveTerminal {
  /** Prints a lasting line: clears the live line, writes `line`, and draws the live line again. */
  print: (line: string) => void;
}

/** The live lines' terminal, and the way every lasting line reaches it. */
export interface StdoutLinesTerminal extends LiveLinesTerminal {
  /** Prints a lasting line: clears the live lines, writes `line`, and draws the live lines again. */
  print: (line: string) => void;
}

/** The live lines' terminal over `stream` when the rule above holds in `env`, else none. */
export const liveLinesTerminal = (
  stream: TerminalStream,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
  timers: Timers = realTimers,
): StdoutLinesTerminal | undefined => {
  if (!takesLive(stream, env)) return undefined;
  // The lines on screen now, so a lasting line from anywhere can go above them.
  let shown: readonly string[] = [];
  // The width they were drawn at.
  let drawnAt = stream.columns;
  // The least screen row the first of the lines is on, or the cursor when none are on screen. Where
  // the cursor keeps its screen row on a narrower window (tmux), rows of the lines that no longer
  // fit above it go into the scrollback; the lines are the only rows to clear when they reach up
  // above row 0, and the rows above them are lasting lines worth keeping. The bound grows with each
  // lasting line, which takes a row at least, and stops at the bottom row.
  let floor = 0;
  // Whether the window got narrower so that rows of the lines may be in the scrollback: the cursor
  // cannot reach them, so the next frame or clear takes the scrollback with it (#1993).
  let pushed = false;
  // Whether the lines may start at row 0 after such a frame or a narrower window that brought them
  // exactly there: a window that gets wider again does not move them down, though `firstAtLeast`
  // then says so. tmux moves the whole screen into the scrollback when it is cleared from its top
  // left corner, so a clear of lines that may start there starts one column on.
  let top = false;
  // While a burst of lasting lines is on, the lines to draw once it is over, if any (#1771).
  let burst: { lines: readonly string[] | undefined } | undefined;
  // One listener on the stream, which looks at the lines before any handler draws them again. It
  // stays while lines are on screen, so a resize between the last handler and the clear counts.
  const handlers = new Set<() => void>();
  let listening = false;
  const bottom = (): number => Math.max(0, (stream.rows ?? 0) - 1);
  const cursorAtLeast = (): number => Math.min(floor + rowsUp(drawnAt, shown), bottom());
  const firstAtLeast = (): number => Math.max(0, cursorAtLeast() - rowsUp(stream.columns, shown));
  const resized = (): void => {
    const now = rowsUp(stream.columns, shown);
    if (cursorAtLeast() < now) pushed = true;
    // Rows that exactly fill the screen above the cursor leave nothing in the scrollback of the
    // lines, but they start at row 0 now.
    if (cursorAtLeast() === now && now > rowsUp(drawnAt, shown)) top = true;
    for (const handler of [...handlers]) handler();
  };
  const listen = (): void => {
    if (listening) return;
    stream.on('resize', resized);
    listening = true;
  };
  const settle = (): void => {
    if (handlers.size > 0 || shown.length > 0) return;
    stream.off('resize', resized);
    listening = false;
  };
  const erase = (): void => {
    if (shown.length === 0) return;
    const first = firstAtLeast();
    backUp(stream, shown);
    if (top || first === 0) {
      stream.moveCursor(1, 0);
      stream.clearScreenDown();
      stream.cursorTo(0);
      stream.clearLine(1);
    } else {
      stream.clearScreenDown();
    }
    if (pushed) stream.write(CLEAR_SCROLLBACK);
    pushed = false;
    floor = first;
    shown = [];
    settle();
  };
  const draw = (lines: readonly string[]): void => {
    listen();
    const first = firstAtLeast();
    stream.write(`${pushed ? CLEAR_SCROLLBACK : ''}${frameOver(stream.columns, shown, lines)}`);
    if (pushed) top = true;
    pushed = false;
    drawnAt = stream.columns;
    floor = Math.max(0, Math.min(first, bottom() + 1 - lines.length));
    shown = lines;
  };
  return {
    marks: marksOf(env, platform),
    columns: () => stream.columns,
    rows: () => stream.rows,
    onResize: (handler) => {
      handlers.add(handler);
      listen();
      return () => {
        handlers.delete(handler);
        settle();
      };
    },
    // Cleared to stop, the lines are not drawn again when the burst is over.
    clear: () => {
      if (burst !== undefined) burst.lines = undefined;
      erase();
    },
    redraw: (lines) => {
      if (burst === undefined) draw(lines);
      else burst.lines = lines;
    },
    // The lines are drawn again once, when the burst the line starts or is part of is over.
    print: (line) => {
      const live = shown;
      erase();
      stream.write(`${line}\n`);
      floor = Math.min(floor + 1, bottom());
      top = false;
      if (burst === undefined) {
        const started: { lines: readonly string[] | undefined } = { lines: undefined };
        burst = started;
        timers.set(() => {
          burst = undefined;
          // The lines are for display: one that cannot be drawn ends nothing.
          try {
            if (started.lines !== undefined) draw(started.lines);
          } catch {}
        }, BURST_MS);
      }
      if (live.length > 0) burst.lines = live;
    },
  };
};

/** The width of a terminal that does not say. */
const UNKNOWN_COLUMNS = 80;

/** The rule characters the hint needs on each side of it, besides the space next to the words. */
const HINT_RULE_MIN = 2;

/**
 * The row between serve's history and its live lines: a rule one column short of the width, as the
 * lines are fitted, so it never wraps; `-` where the marks are ASCII, since a terminal that cannot
 * show the braille mark may not show `─` either, nor the `·` of the hint. The `hint`, when it fits
 * with two rule characters on each side, is centred in the rule, an odd remainder going on the right.
 */
export const separatorOf = (
  marks: readonly string[],
  columns: number | undefined,
  hint?: string,
): string => {
  const ascii = !marks.some((mark) => /[^ -~]/.test(mark));
  const rule = ascii ? '-' : '─';
  const width = Math.max(0, (columns ?? UNKNOWN_COLUMNS) - 1);
  if (hint !== undefined) {
    const words = ` ${ascii ? hint.replaceAll('·', '-') : hint} `;
    const rest = width - words.length;
    if (rest >= 2 * HINT_RULE_MIN) {
      const left = Math.floor(rest / 2);
      return `${rule.repeat(left)}${words}${rule.repeat(rest - left)}`;
    }
  }
  return rule.repeat(width);
};

/**
 * The hint the separator carries inside tmux, with the words for tmux's `prefix` key name (`C-a`
 * becomes `Ctrl+A`); a name that is no `C-<letter>` key gives tmux's default, `Ctrl+B`.
 */
export const tmuxHintOf = (prefix: string): string => {
  const letter = /^C-([a-z])$/i.exec(prefix.trim())?.[1] ?? 'b';
  return `Ctrl+C stops serve · Ctrl+${letter.toUpperCase()} D leaves it running`;
};

/**
 * `terminal` with the separator drawn above its lines, in the same frame: it is erased, counted
 * going back up and drawn again at the width now with them, and shows only while they do. It takes
 * a row of the height the lines are given, so the terminal's last row stays free. A `hint` goes in
 * the separator at every width it fits.
 */
export const separated = (terminal: StdoutLinesTerminal, hint?: string): StdoutLinesTerminal => ({
  ...terminal,
  rows: () => {
    const rows = terminal.rows();
    return rows === undefined ? undefined : rows - 1;
  },
  redraw: (lines) => {
    terminal.redraw(
      lines.length === 0
        ? lines
        : [separatorOf(terminal.marks, terminal.columns(), hint), ...lines],
    );
  },
});

/** The live terminal over `stream` when the rule above holds in `env`, else none. */
export const liveTerminal = (
  stream: TerminalStream,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): StdoutTerminal | undefined => {
  if (!takesLive(stream, env)) return undefined;
  // The live line on screen now, so a lasting line from anywhere can go over it.
  let shown: string | undefined;
  const clear = (): void => {
    stream.cursorTo(0);
    stream.clearLine(0);
    shown = undefined;
  };
  // Over the old line in place, then clear what is left to its right: never a blank frame
  // between two lines.
  const rewrite = (text: string): void => {
    stream.cursorTo(0);
    stream.write(text);
    stream.clearLine(1);
    shown = text;
  };
  return {
    marks: marksOf(env, platform),
    columns: () => stream.columns,
    onResize: resizing(stream),
    clear,
    rewrite,
    print: (line) => {
      const live = shown;
      if (live !== undefined) clear();
      stream.write(`${line}\n`);
      if (live !== undefined) rewrite(live);
    },
  };
};
