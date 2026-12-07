// Proves that a reformat of docs/design/ changed no word: each page, with its line breaks joined
// back, is the text it was at a base commit.

export interface RunDeps {
  /** The paths of the Markdown files in docs/design/ now. */
  list: () => string[];
  /** The text of a file at the base commit. */
  before: (path: string) => string;
  /** The text of a file now. */
  after: (path: string) => string;
  out: (text: string) => void;
}

// Whether two texts hold the same words in the same order, whatever their line breaks.
export const sameWords = (_before: string, _after: string): boolean => {
  throw new Error('not implemented');
};

// The base commit the command compares with, from its arguments.
export const sameWordsArgs = (_argv: string[]): { base: string } => {
  throw new Error('not implemented');
};

// The command without the process: 1 when a page's words changed, else 0.
export const run = (_deps: RunDeps): number => {
  throw new Error('not implemented');
};
