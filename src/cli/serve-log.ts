// The log file `foedrum serve` appends its lasting lines to, in the Brewery checkout's own
// `.foedrum/` folder: one file per UTC day, the last seven days kept (ADR 1666).

import { appendFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export interface ServeLogOptions {
  /** The Brewery's checkout: its `.foedrum/` folder holds the log. */
  checkout: string;
  clock: () => Date;
  /** Foedrum's version, named by the start line. */
  version: string;
}

/** The open log of one serve run. */
export interface ServeLog {
  /** Appends one lasting line, as it was printed, with its UTC time. */
  write: (line: string) => void;
}

const DAYS_KEPT = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_FILE = /^\d{4}-\d\d-\d\d\.log$/;
// A line break inside an event would split it into two lines for a watcher.
const LINE_BREAKS = new RegExp(`[\\r\\n${String.fromCodePoint(0x2028, 0x2029)}]`, 'g');

/**
 * Opens the log of a serve start: makes the folder, removes the days past their keeping, and
 * writes the start line naming the version.
 */
export const openServeLog = (options: ServeLogOptions): ServeLog => {
  const { checkout, clock, version } = options;
  const folder = join(checkout, '.foedrum', 'serve-log');
  mkdirSync(folder, { recursive: true });

  let keptFor = '';
  const write = (line: string): void => {
    const iso = clock().toISOString();
    const day = iso.slice(0, 10);
    if (day !== keptFor) {
      keptFor = day;
      // The day in the name decides, never the file's age.
      const first = new Date(Date.parse(day) - (DAYS_KEPT - 1) * DAY_MS).toISOString().slice(0, 10);
      for (const name of readdirSync(folder)) {
        if (DAY_FILE.test(name) && name < `${first}.log`)
          rmSync(join(folder, name), { force: true });
      }
    }
    const text = line.replace(LINE_BREAKS, ' ');
    appendFileSync(join(folder, `${day}.log`), `${iso.slice(0, 19)}Z ${text}\n`);
  };

  write(`foedrum serve: started, version ${version}`);
  return { write };
};
