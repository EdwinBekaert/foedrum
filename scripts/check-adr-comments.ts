// Part of `npm run check`: fails when a comment in the code names an ADR, naming the file and the
// line. Strings, regular expressions and Markdown may name one; only comments may not.

export interface RunDeps {
  /** The paths of the files to look at, each relative to the root, with `/`. */
  list: () => string[];
  read: (path: string) => string;
  out: (text: string) => void;
}

/** The 1-based numbers of the lines of a source file's text where a comment names an ADR. */
export const adrCommentLines = (_path: string, _text: string): number[] => {
  throw new Error('not implemented');
};

// The command without the process: 1 when a comment names an ADR, else 0.
export const run = (_deps: RunDeps): number => {
  throw new Error('not implemented');
};

/**
 * run over the code folders under `root`, only when the file is the script run (`isMain`), else
 * undefined.
 */
export const exitCodeWhenMain = (
  _isMain: boolean,
  _root: string,
  _out: (text: string) => void,
): number | undefined => {
  throw new Error('not implemented');
};
