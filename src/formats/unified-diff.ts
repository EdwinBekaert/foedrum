// git's unified diff, as the red proof and the testsUnchanged guard read it (ADR 0078): the lines
// each file gained and lost. Pure.

/** One file of a diff: its path before and after (absent when it was added or deleted). */
export interface DiffFile {
  oldPath?: string;
  newPath?: string;
  added: readonly string[];
  /** The line at the tip of each of `added`, in its order: parseDiff always gives them (ADR 0274). */
  addedAt?: readonly number[];
  removed: readonly string[];
  /** The line before the change of each of `removed`, in its order: only when `parseDiff` is asked (ADR 0488). */
  removedAt?: readonly number[];
}

const ESCAPES: Readonly<Record<string, number>> = {
  a: 7,
  b: 8,
  t: 9,
  n: 10,
  v: 11,
  f: 12,
  r: 13,
  '"': 34,
  '\\': 92,
};

/**
 * The files of `batch` with only the added lines `round` also added, matched by path and by line at
 * the tip: both diffs end at the same commit, and a line `batch` lacks is never in the result.
 */
export function commonChange(batch: readonly DiffFile[], round: readonly DiffFile[]): DiffFile[] {
  return batch.map((file) => {
    const also = new Set(round.find(({ newPath }) => newPath === file.newPath)?.addedAt);
    const at = file.addedAt ?? [];
    const kept = at.map((line) => also.has(line));
    return {
      ...file,
      added: file.added.filter((_, index) => kept[index]),
      addedAt: at.filter((_, index) => kept[index]),
    };
  });
}

/** A path as git writes it in a header: C-quoted when it has special characters. */
function unquote(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  const bytes: number[] = [];
  const inner = path.slice(1, -1);
  for (let index = 0; index < inner.length; index++) {
    const char = inner[index] ?? '';
    if (char !== '\\') {
      bytes.push(...Buffer.from(char, 'utf8'));
      continue;
    }
    const octal = /^[0-7]{3}/.exec(inner.slice(index + 1))?.[0];
    if (octal !== undefined) {
      bytes.push(Number.parseInt(octal, 8));
      index += 3;
    } else {
      const next = inner[index + 1] ?? '';
      bytes.push(ESCAPES[next] ?? next.charCodeAt(0));
      index++;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/** The path of a `---` or `+++` header without its prefix, or undefined for /dev/null. */
function headerPath(rest: string, prefix: 'a/' | 'b/'): string | undefined {
  // git ends a header path that has a space with a tab.
  const path = unquote(rest.replace(/\t$/, ''));
  if (path === '/dev/null') return undefined;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/**
 * The files of `git diff` output made with `--no-color`, `--no-renames` and the a/ b/ prefixes,
 * with the line of each removed line (`removedAt`) when `withRemovedAt` is set.
 */
export function parseDiff(text: string, withRemovedAt = false): DiffFile[] {
  const files: {
    oldPath?: string;
    newPath?: string;
    added: string[];
    addedAt: number[];
    removed: string[];
    removedAt?: number[];
  }[] = [];
  // Lines left in the current hunk, old and new: inside one, every line is content.
  let oldLeft = 0;
  let newLeft = 0;
  // The line at the tip the hunk's next added or context line is, and the line before the change
  // the next removed or context line is.
  let next = 0;
  let nextOld = 0;
  for (const line of text.split('\n')) {
    const file = files.at(-1);
    if (file !== undefined && (oldLeft > 0 || newLeft > 0)) {
      if (line.startsWith('+')) {
        file.added.push(line.slice(1));
        file.addedAt.push(next++);
        newLeft--;
      } else if (line.startsWith('-')) {
        file.removed.push(line.slice(1));
        file.removedAt?.push(nextOld++);
        oldLeft--;
      } else if (line.startsWith(' ')) {
        oldLeft--;
        newLeft--;
        next++;
        nextOld++;
      }
      // `\ No newline at end of file` takes no line of either side.
      continue;
    }
    if (line.startsWith('diff --git ')) {
      files.push({
        added: [],
        addedAt: [],
        removed: [],
        ...(withRemovedAt ? { removedAt: [] } : {}),
      });
    } else if (file !== undefined && line.startsWith('--- ')) {
      const path = headerPath(line.slice(4), 'a/');
      if (path !== undefined) file.oldPath = path;
    } else if (file !== undefined && line.startsWith('+++ ')) {
      const path = headerPath(line.slice(4), 'b/');
      if (path !== undefined) file.newPath = path;
    } else {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (hunk !== null) {
        nextOld = Number(hunk[1]);
        oldLeft = Number(hunk[2] ?? 1);
        next = Number(hunk[3]);
        newLeft = Number(hunk[4] ?? 1);
      }
    }
  }
  return files;
}
