// Whether the Blender's merge left the batch's own change as it was (ADR 1402).

import { z } from '../schemas/zod.ts';

/** What the driver records of a merge the Blender concluded, in the output of its attempt. */
const Measured = z.object({ ownChange: z.enum(['same', 'differs']) });

/** The measure of the merge in a succeeded attempt's `output`; none when it holds none. */
export function ownChangeOf(output: unknown): 'same' | 'differs' | undefined {
  const read = Measured.safeParse(output);
  return read.success ? read.data.ownChange : undefined;
}

/** `output`, the out doc of a succeeded attempt, with the measure of its merge added. */
export function withOwnChange(output: unknown, ownChange: 'same' | 'differs') {
  return { ...z.record(z.string(), z.json()).parse(output), ownChange };
}

/**
 * What a diff changes, without what main's merge moves: line numbers, context lines, and the
 * `index` line of a file whose hunks show its change. A file with no hunk keeps its `index` line,
 * since its blob is all there is to read.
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
      // The function git names after the second @@: a hunk moved into another function differs.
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

/** Whether `before` and `after`, the batch's diffs around a merge, change the same lines. */
export function sameOwnChange(before: string, after: string): boolean {
  return changesOf(before) === changesOf(after);
}
