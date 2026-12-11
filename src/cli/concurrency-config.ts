// The counts `concurrency` and `checkConcurrency` of foedrum.jsonc: `foedrum concurrency` writes
// them into the file with its comments and layout kept, and serve reads them again at every tick, so
// a command and a hand edit both take effect without a restart (docs/design/intake/limits.md).

/** The counts serve runs with: `checkConcurrency` is absent when no cap is set. */
export interface Counts {
  /** How many batches may be Ordered or Brewing at once; 1 when foedrum.jsonc names none. */
  concurrency: number;
  /** How many check steps may run at once; absent for no cap. */
  checkConcurrency?: number;
}

/** What `setConcurrency` gives: the file's new text, or why the file is left as it is. */
export type Edited = { kind: 'edited'; text: string } | { kind: 'refused'; reason: string };

/**
 * `text`, the content of foedrum.jsonc, with `concurrency` set to `change.concurrency` and, when
 * given, `checkConcurrency` to `change.checkConcurrency`; everything else of it stays as it is, a
 * key it lacks added on a line of its own. Refused, with the reason, unless the whole file with the
 * new values passes its schema.
 */
export const setConcurrency = (
  _text: string,
  _change: { concurrency: number; checkConcurrency?: number },
): Edited => {
  throw new Error('not implemented');
};

/** What `readCounts` gives: the counts the file names, or the first problem that stops it. */
export type ReadCounts = { kind: 'read'; counts: Counts } | { kind: 'refused'; problem: string };

/** The counts foedrum.jsonc names, defaults filled in, when the whole file passes its schema. */
export const readCounts = (_text: string): ReadCounts => {
  throw new Error('not implemented');
};

/** The counts serve runs with, read again from the file at every tick. */
export interface LiveCounts {
  /** The counts now: the last that the file named while it passed. */
  counts(): Counts;
  /**
   * Reads the file again; the lines serve says for it, none when nothing changed: one line naming
   * what changed, or one naming why the file is not read and the counts kept, said once while that
   * problem stays.
   */
  refresh(): string[];
}

/** Counts that start as `start` and follow the file `read` gives the text of. */
export const liveCounts = (_start: Counts, _read: () => string): LiveCounts => {
  throw new Error('not implemented');
};
