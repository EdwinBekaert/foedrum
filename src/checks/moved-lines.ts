// The lines a change only moved, as git finds them in a coloured diff (`--color-moved=blocks`): the
// one reading of "moved" that the mutants step and the ADR list share. Pure.

import type { DiffFile } from '../formats/unified-diff.ts';

/** A line of the new side that git colours as moved: its file, its line in that file and its text. */
export interface MovedLine {
  /** The path of the file in the new tree, or `/dev/null`. */
  file: string;
  /** The line's number in the new file. */
  line: number;
  text: string;
}

/**
 * The lines git colours as moved in `diff`, the coloured diff the ADR list's `diffArgs` asks for. A
 * line the change also edits is written, never moved; a diff with no colour has none.
 */
export const movedLines = (_diff: string): MovedLine[] => {
  throw new Error('not implemented');
};

/**
 * `files`, the plain diff of the change, without the lines `coloured`, the coloured diff of the same
 * change, shows as moved: they leave `added` and `addedAt`, and `removed` is left as it is.
 */
export const withoutMoved = (_files: readonly DiffFile[], _coloured: string): DiffFile[] => {
  throw new Error('not implemented');
};
