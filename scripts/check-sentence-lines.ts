// Part of `npm run check`: fails when a line in docs/design/ holds more than one sentence, so that
// git merges the pages sentence by sentence.

export interface RunDeps {
  /** The paths of the files in docs/design/, each starting `docs/design/`. */
  list: () => string[];
  read: (path: string) => string;
  out: (text: string) => void;
}

// The sentences of one line of prose.
export const sentences = (_line: string): string[] => {
  throw new Error('not implemented');
};

// The 1-based numbers of the lines of a Markdown text that hold more than one sentence.
export const longLines = (_text: string): number[] => {
  throw new Error('not implemented');
};

// The command without the process: 1 when a line of a page holds more than one sentence, else 0.
export const run = (_deps: RunDeps): number => {
  throw new Error('not implemented');
};
