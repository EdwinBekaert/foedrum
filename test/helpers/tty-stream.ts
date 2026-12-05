// A terminal stream for the board of `foedrum status --watch` that keeps what is written to it.

import type { TerminalStream } from '../../src/cli/live-terminal.ts';

/** A TTY of `columns` columns that keeps each write and calls `written` after it. */
export const ttyStream = (
  written: (text: string) => void = () => {},
  columns = 100,
): { stream: TerminalStream; writes: string[] } => {
  const writes: string[] = [];
  const stream: TerminalStream = {
    isTTY: true,
    columns,
    rows: 30,
    on: () => {},
    off: () => {},
    cursorTo: () => true,
    moveCursor: () => true,
    clearLine: () => true,
    clearScreenDown: () => true,
    write: (text) => {
      writes.push(text);
      written(text);
      return true;
    },
  };
  return { stream, writes };
};
