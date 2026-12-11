// The older test files a change reaches, for the Gauger before it writes: the files of the code map
// (or a sub-order's plan entry) read against the base's test map and the imports of the base's test
// files, with no run. The rules are docs/design/checks/red-proof.md's.

import { posix } from 'node:path';
import { areaOf, type EffectiveModule } from './test-map.ts';

/** One place of a map line: a path, with its lines after a colon. */
const MAP_PLACE = /^([^\s:—]+)(?::[\d-]*)?$/;

// A path has a folder or an extension, which the first word of a sentence has not.
const isPath = (path: string | undefined): path is string =>
  path !== undefined && /[./]/.test(path);

/**
 * The paths of a map line, `path[:lines] — why`, with a list dash, backticks around a path, a note in
 * brackets after one, and several places joined by a comma or `and`; none when any place of the line
 * is not a path, as in a sentence.
 */
const linePaths = (line: string): string[] => {
  const dash = line.indexOf(' —');
  if (dash < 0) return [];
  const label = line
    .slice(0, dash)
    .replace(/^\s*(?:[-*]\s+)?/, '')
    .replaceAll('`', '')
    .replace(/ \([^()]*\)/g, '');
  // The numbers after a comma belong to the lines of the place before them.
  const places = label
    .split(/,\s*| and /)
    .map((place) => place.trim())
    .filter((place) => !/^[\d-]+$/.test(place))
    .map((place) => MAP_PLACE.exec(place)?.[1]);
  return places.every(isPath) ? places : [];
};

/**
 * The paths a Maltster's map names: each path of each `path[:lines] — why` line, once each, in the
 * order the map first names them; a heading, prose and frontmatter name none.
 */
export const mapPaths = (text: string): string[] => [
  ...new Set(text.split('\n').flatMap(linePaths)),
];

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
export const capOlderTests = (ranked: readonly string[], max: number): string[] =>
  ranked.length <= max
    ? [...ranked]
    : [
        ...ranked.slice(0, max),
        `and ${ranked.length - max} more are not listed: a Grep for the touched files finds them`,
      ];

/**
 * The test files among `testFiles`, the base's files with their text, that a change to `touched`
 * reaches: a file in a test area of `modules` that is itself touched, or that imports a touched
 * file, with its extension or without. Ranked: the touched test files, then the files that import a
 * touched file that no more than `HUB_SHARE` of the test files import, then those that reach the
 * change only through a hub; by path within a rank.
 */
export const olderTestsReaching = (
  touched: readonly string[],
  testFiles: ReadonlyMap<string, string>,
  modules: readonly EffectiveModule[],
  { foldCase }: { foldCase: boolean },
): string[] => {
  const key = (path: string): string => (foldCase ? path.toLowerCase() : path);
  // An inline module's tests have no area of their own, so its files read as code.
  const tests = [...testFiles].filter(
    ([path]) => areaOf(modules, path, foldCase)?.area === 'tests',
  );
  const imports = tests.map(([path, text]) => ({
    path,
    from: new Set(importedPaths(path, text).map(key)),
  }));
  const named = new Set(touched.map(key));
  // A touched file is imported with its extension or without.
  const touchedFiles = touched.map((path) => [key(path), key(path.replace(/\.[^./]+$/, ''))]);
  const imported = (names: readonly string[], from: ReadonlySet<string>) =>
    names.some((name) => from.has(name));
  const hubFiles = touchedFiles.filter(
    (names) =>
      imports.filter(({ from }) => imported(names, from)).length > HUB_SHARE * tests.length,
  );
  const rankOf = (path: string, from: ReadonlySet<string>): number | undefined => {
    if (named.has(key(path))) return 0;
    const reached = touchedFiles.filter((names) => imported(names, from));
    if (reached.some((names) => !hubFiles.includes(names))) return 1;
    return reached.length > 0 ? 2 : undefined;
  };
  return imports
    .flatMap(({ path, from }) => {
      const rank = rankOf(path, from);
      return rank === undefined ? [] : [{ path, rank }];
    })
    .sort((a, b) => a.rank - b.rank || (a.path < b.path ? -1 : 1))
    .map(({ path }) => path);
};
