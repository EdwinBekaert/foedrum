// Which of a Taster's findings name a place the Gauger's tests guard keeps (ADR 0528): those go back
// to the Gauger, since the Cellarman may not change that place (ADR 0358).

import type { TastingFinding } from '../schemas/out-doc.ts';

/**
 * What the tests guard keeps of the Gauger's tests: `files`, test files the batch's base holds, of
 * which every line is kept; `lines`, the lines the Gauger's red step added to a test file, by path.
 */
export interface KeptTests {
  files: ReadonlySet<string>;
  lines: ReadonlyMap<string, ReadonlySet<number>>;
}

/**
 * The numbers, from 0 and in order, of the `findings` whose file and line `kept` keeps: a line of a
 * file in `kept.files`, or a line in `kept.lines` of its file. A finding with no file, or in a file
 * or at a line the guard does not keep, is the step's own.
 */
export function gaugerFindings(
  _findings: readonly Pick<TastingFinding, 'file' | 'line'>[],
  _kept: KeptTests,
): number[] {
  throw new Error('not implemented');
}
