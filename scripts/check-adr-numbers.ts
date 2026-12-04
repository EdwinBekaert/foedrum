// Part of `npm run check`: fails when two files in docs/adr/ have the same four-digit number,
// naming both. Only the names are read; the index's other checks run at a milestone's end.

export interface RunDeps {
  /** The names of the files in docs/adr/. */
  list: () => string[];
  out: (text: string) => void;
}

// The command without the process: 1 when two records share a number, else 0.
export const run = (_deps: RunDeps): number => {
  throw new Error('not implemented');
};
