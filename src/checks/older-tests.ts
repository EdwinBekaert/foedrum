// The older test files a change reaches, for the Gauger before it writes: the files of the code map
// (or a sub-order's plan entry) read against the base's test map and the imports of the base's test
// files, with no run. The rules are docs/design/checks/red-proof.md's.

import type { EffectiveModule } from './test-map.ts';

/**
 * The paths a Maltster's map names: the path of each `path[:lines] — why` line, once each, in the
 * order the map first names them; a heading, prose and frontmatter name none.
 */
export const mapPaths = (_text: string): string[] => {
  throw new Error('not implemented');
};

/**
 * The repository paths a test file's relative imports name, as written (an extension is neither
 * added nor changed), once each, in the order first imported; a package or a `node:` import names
 * none, nor does one that leaves the repository's root.
 */
export const importedPaths = (_file: string, _text: string): string[] => {
  throw new Error('not implemented');
};

/**
 * The test files among `testFiles`, the base's files with their text, that a change to `touched`
 * reaches: a file in a test area of `modules` that is itself touched, or that imports a touched
 * file, with its extension or without. Sorted by path.
 */
export const olderTestsReaching = (
  _touched: readonly string[],
  _testFiles: ReadonlyMap<string, string>,
  _modules: readonly EffectiveModule[],
  _options: { foldCase: boolean },
): string[] => {
  throw new Error('not implemented');
};
