// Whether a merge left the batch's own change as it was, which decides if the steps after green run
// again after the Blender (ADR 1402).

import { z } from '../schemas/zod.ts';

/** What the driver records of a merge the Blender concluded, in the output of its attempt. */
const Measured = z.object({ ownChange: z.enum(['same', 'differs']) });

/** The measure of the merge in `output`, the output of a succeeded attempt; none when it holds none. */
export function ownChangeOf(output: unknown): 'same' | 'differs' | undefined {
  const read = Measured.safeParse(output);
  return read.success ? read.data.ownChange : undefined;
}

/** `output`, the out doc of a succeeded attempt, with the measure of its merge added. */
export function withOwnChange(output: unknown, ownChange: 'same' | 'differs') {
  return { ...z.record(z.string(), z.json()).parse(output), ownChange };
}

/**
 * The lines a diff changes, file by file: what each file's section holds besides its `index` line
 * and the line numbers and context lines of its hunks, which a merge of the base moves without the
 * batch changing a line. The shape of a hunk stays: where it starts, the function its header names
 * and how many unchanged lines lie between two changed lines of it, so a changed line moved past
 * one, or a hunk moved into another function, reads as a difference. A file
 * without a hunk (binary, a mode or a rename) keeps its `index` line, since its blob is all there
 * is to read.
 */
function changesOf(diff: string): string {
  const files: {
    header: string[];
    changed: string[];
    hunked: boolean;
    /** The unchanged lines since the last changed line of the hunk; none before its first. */
    gap?: number;
  }[] = [];
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      files.push({ header: [line], changed: [], hunked: false });
      continue;
    }
    const file = files.at(-1);
    if (file === undefined) continue;
    if (line.startsWith('@@')) {
      file.hunked = true;
      // The function git names after the header's second @@ stays: a hunk moved into another
      // function is a change, though its lines and their shape are the same.
      file.changed.push(`@@${line.slice(line.indexOf('@@', 2) + 2)}`);
      delete file.gap;
    } else if (!file.hunked) {
      file.header.push(line);
    } else if (line.startsWith(' ')) {
      if (file.gap !== undefined) file.gap += 1;
    } else if (line.startsWith('+') || line.startsWith('-')) {
      if (file.gap) file.changed.push(` ${file.gap}`);
      file.gap = 0;
      file.changed.push(line);
    }
  }
  return files
    .map(({ header, changed, hunked }) =>
      [...header.filter((line) => !hunked || !line.startsWith('index ')), ...changed].join('\n'),
    )
    .sort()
    .join('\0');
}

/**
 * Whether the batch's own change is the same in `before` and `after`: each is the diff of the batch
 * against its base, taken before and after the merge that brought the moved base in. Compared on the
 * lines the batch added and removed, in order, in each file: where its hunks sit and the context
 * around them are main's to move, so a Blender's edit inside the batch's own lines differs.
 */
export function sameOwnChange(before: string, after: string): boolean {
  return changesOf(before) === changesOf(after);
}
