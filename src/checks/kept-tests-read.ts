// Where a line the Gauger's red step added to a test file is after a later step changed the file
// (ADR 0528), so a finding at a line of the tip is read against the lines the guard keeps.

import type { DiffFile } from '../formats/unified-diff.ts';

/**
 * The line `line` of a test file as the red step left it, as it is after a later step's change of
 * the file, `file`: moved up by each line the step removed before it, by the line it had before the
 * change (`removedAt`). A line removed at `line` itself is not before it.
 */
export function movedLine(_line: number, _file: Pick<DiffFile, 'removedAt'>): number {
  throw new Error('not implemented');
}
