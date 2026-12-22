// What `testsAddedBy` reads of a round: its changed files, and a report of tests that passed.

import type { MappedReport } from '../../src/checks/red-proof.ts';
import type { DiffFile } from '../../src/formats/unified-diff.ts';

/** A report of passing tests of `names`, which node places at no line. */
export const unplacedReport = (...names: string[]): MappedReport[] => [
  {
    tests: names.map((name) => ({ name, result: 'passed' as const, leaf: true, detail: '' })),
    other: '',
  },
];

/** A change of the file at `path` in place: the lines it gained and the lines it lost. */
export const fileChange = (path: string, added: string[], removed: string[]): DiffFile => ({
  oldPath: path,
  newPath: path,
  added,
  removed,
  addedAt: added.map((_, index) => index + 3),
});
