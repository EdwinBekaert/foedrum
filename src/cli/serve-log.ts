// The log file `foedrum serve` appends its lasting lines to, in the Brewery checkout's own
// `.foedrum/` folder (ADR 1666).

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

/**
 * Opens the log of a serve start: makes the folder, removes the days past their keeping, and
 * writes the start line naming the version.
 */
export const openServeLog = (_options: ServeLogOptions): ServeLog => {
  throw new Error('not implemented');
};
