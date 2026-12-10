// The older test files a change reaches, for the Gauger before it writes: the files of the code map
// (or a sub-order's plan entry) read against the base's test map and the imports of the base's test
// files, with no run. The rules are docs/design/checks/red-proof.md's.

import { posix } from 'node:path';
import { areaOf, type EffectiveModule } from './test-map.ts';

/** A map line, `path[:lines] — why`, with the dash of a list and backticks around the path allowed. */
const MAP_LINE = /^\s*(?:[-*]\s+)?`?([^\s`:—]+)(?::[\d,-]*)?`?\s+—/;

/**
 * The paths a Maltster's map names: the path of each `path[:lines] — why` line, once each, in the
 * order the map first names them; a heading, prose and frontmatter name none.
 */
export const mapPaths = (text: string): string[] => {
  const paths = new Set<string>();
  for (const line of text.split('\n')) {
    const [, path] = MAP_LINE.exec(line) ?? [];
    // A path has a folder or an extension, which the first word of a sentence has not.
    if (path !== undefined && /[./]/.test(path)) paths.add(path);
  }
  return [...paths];
};

/** A relative import: `from`, a bare `import`, `import(` or `require(`, then the quoted path. */
const IMPORT = /\b(?:from|import|require\s*\(|import\s*\()\s*(['"])(\.{1,2}(?:\/[^'"\n]*)?)\1/g;

/**
 * The repository paths a test file's relative imports name, as written (an extension is neither
 * added nor changed), once each, in the order first imported; a package or a `node:` import names
 * none, nor does one that leaves the repository's root.
 */
export const importedPaths = (file: string, text: string): string[] => {
  const paths = new Set<string>();
  for (const [, , spec = ''] of text.matchAll(IMPORT)) {
    const path = posix.join(posix.dirname(file), spec);
    if (!/^\.\.(?:\/|$)/.test(path)) paths.add(path);
  }
  return [...paths];
};

/** How many test files the Gauger's list names; the files past it are counted, not named. */
export const MAX_LISTED = 30;

/**
 * A file that more than this share of the base's test files import is a hub: a test file that
 * reaches the change only through hubs ranks last.
 */
export const HUB_SHARE = 0.1;

/**
 * The lines of the Gauger's list: the first `max` of `ranked`, and when more were left out a last
 * line that says how many and that a Grep finds them.
 */
export const capOlderTests = (_ranked: readonly string[], _max: number): string[] => {
  throw new Error('not implemented');
};

/**
 * The test files among `testFiles`, the base's files with their text, that a change to `touched`
 * reaches: a file in a test area of `modules` that is itself touched, or that imports a touched
 * file, with its extension or without. Sorted by path.
 */
export const olderTestsReaching = (
  touched: readonly string[],
  testFiles: ReadonlyMap<string, string>,
  modules: readonly EffectiveModule[],
  { foldCase }: { foldCase: boolean },
): string[] => {
  const key = (path: string): string => (foldCase ? path.toLowerCase() : path);
  const reached = new Set(
    touched.flatMap((path) => [key(path), key(path.replace(/\.[^./]+$/, ''))]),
  );
  return [...testFiles]
    .filter(
      ([path, text]) =>
        // An inline module's tests have no area of their own, so its files read as code.
        areaOf(modules, path, foldCase)?.area === 'tests' &&
        (reached.has(key(path)) ||
          importedPaths(path, text).some((from) => reached.has(key(from)))),
    )
    .map(([path]) => path)
    .sort();
};
