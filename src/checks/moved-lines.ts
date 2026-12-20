// The lines a change wrote and the lines it only moved, as git colours them in a coloured diff
// (`diffArgs` in adr-list.ts asks for it): the one reading of "moved" that the mutants step and the
// ADR list share. Pure.

import { stripVTControlCharacters } from 'node:util';
import type { DiffFile } from '../formats/unified-diff.ts';

/** A line of the new side that git colours as moved: its file, its line in that file and its text. */
export interface MovedLine {
  /** The path of the file in the new tree, or `/dev/null`. */
  file: string;
  /** The line's number in the new file. */
  line: number;
  text: string;
}

/** An added line of the new side, written or moved. */
export interface AddedLine extends MovedLine {
  /** Whether git colours it as written: a moved line has its own two colours. */
  written: boolean;
}

// The sign of a line that git colours as written (`color.diff.new=green`); a moved line has its
// own two colours and an old, removed or context line none that starts so.
const WRITTEN = '\u001b[32m+';
// A file header (`+++ b/<path>`) is bold: `color.diff.meta` is fixed so it never starts like WRITTEN.
// A hunk header is cyan and a context line plain (`color.diff.frag`, `color.diff.context`), so the
// line numbers below hold under any setting of the user's.
const HEADER = '\u001b[1m+++ ';
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape that opens git's colour is what it reads.
const HUNK = /^\u001b\[36m@@ -\d+(?:,\d+)? \+(\d+)/;
// An added line in any colour.
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape that opens git's colour is what it reads.
const ADDED = /^\u001b\[[\d;]*m\+/;

/**
 * The added lines of `diff`, the coloured diff `diffArgs` asks for, each with its file and its line
 * in the new file; 0 when the diff gave no hunk header before it. A diff with no colour has none.
 */
export const addedLines = (diff: string): AddedLine[] => {
  const found: AddedLine[] = [];
  let file = '';
  let next = 0;
  for (const raw of diff.split('\n')) {
    const hunk = HUNK.exec(raw);
    if (raw.startsWith(HEADER)) {
      // git ends the name of a path with a space in it with a tab.
      file = stripVTControlCharacters(raw)
        .slice('+++ '.length)
        .replace(/^b\//, '')
        .replace(/\t$/, '');
    } else if (hunk !== null) {
      next = Number(hunk[1]);
    } else {
      const added = ADDED.test(raw);
      if (added) {
        found.push({
          file,
          line: next,
          text: stripVTControlCharacters(raw).slice(1),
          written: raw.startsWith(WRITTEN),
        });
      }
      // A context line takes a line of the new side too.
      if (added || raw.startsWith(' ')) next += 1;
    }
  }
  return found;
};

/**
 * The lines git colours as moved in `diff`. A line the change also edits is written, never moved.
 */
export const movedLines = (diff: string): MovedLine[] =>
  addedLines(diff)
    .filter(({ written }) => !written)
    .map(({ file, line, text }) => ({ file, line, text }));

/**
 * `files`, the plain diff of the change, without the lines `coloured`, the coloured diff of the same
 * change, shows as moved: they leave `added` and `addedAt`, and `removed` is left as it is.
 */
export const withoutMoved = (files: readonly DiffFile[], coloured: string): DiffFile[] => {
  const movedAt = new Map<string, Set<number>>();
  for (const { file, line } of movedLines(coloured)) {
    movedAt.set(file, (movedAt.get(file) ?? new Set<number>()).add(line));
  }
  return files.map((file) => {
    const moved = movedAt.get(file.newPath ?? '');
    const { addedAt } = file;
    if (moved === undefined || addedAt === undefined) return file;
    const kept = addedAt.map((line) => !moved.has(line));
    return {
      ...file,
      added: file.added.filter((_, index) => kept[index]),
      addedAt: addedAt.filter((_, index) => kept[index]),
    };
  });
};
