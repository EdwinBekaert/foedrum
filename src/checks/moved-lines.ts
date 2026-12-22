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
 * The lines every one of the coloured diffs shows as moved. They are diffs of ranges that end on the
 * same commit, so a line of the new file is one line in all.
 */
const movedInAll = (diffs: readonly string[]): MovedLine[] => {
  const seen = new Map<string, { moved: MovedLine; count: number }>();
  for (const diff of diffs) {
    for (const moved of movedLines(diff)) {
      const key = `${moved.file}\0${moved.line}`;
      seen.set(key, { moved, count: (seen.get(key)?.count ?? 0) + 1 });
    }
  }
  return [...seen.values()].filter(({ count }) => count === diffs.length).map(({ moved }) => moved);
};

/**
 * `files`, the plain diff of the change, without the lines `coloured`, the coloured diff of the same
 * change, shows as moved: they leave `added` and `addedAt`, and `removed` is left as it is. Given
 * more coloured diffs of ranges that end on the same commit, a line leaves only when all show it moved.
 */
export const withoutMoved = (files: readonly DiffFile[], ...coloured: string[]): DiffFile[] => {
  const movedAt = new Map<string, Set<number>>();
  for (const { file, line } of movedInAll(coloured)) {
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

/**
 * `files` without the removed lines that moved: each moved line of `coloured` takes one removed line
 * of its text, indentation apart, out of `removed` and `removedAt` of its own file. The colours of
 * the old side are no setting this reading fixes, so it matches by text, and only within a file: a
 * short line such as `}` moved in one file must not hide its deletion in another.
 */
export const withoutMovedAway = (files: readonly DiffFile[], ...coloured: string[]): DiffFile[] => {
  const owed = new Map<string, number>();
  const keyOf = (file: string | undefined, text: string): string => `${file}\0${text.trim()}`;
  for (const { file, text } of movedInAll(coloured)) {
    owed.set(keyOf(file, text), (owed.get(keyOf(file, text)) ?? 0) + 1);
  }
  return files.map((file) => {
    const { removedAt } = file;
    if (removedAt === undefined) return file;
    const kept = file.removed.map((text) => {
      const key = keyOf(file.newPath, text);
      const left = owed.get(key) ?? 0;
      if (left > 0) owed.set(key, left - 1);
      return left === 0;
    });
    return {
      ...file,
      removed: file.removed.filter((_, index) => kept[index]),
      removedAt: removedAt.filter((_, index) => kept[index]),
    };
  });
};
