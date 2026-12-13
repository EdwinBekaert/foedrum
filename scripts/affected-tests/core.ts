// Which test files a change reaches: the test files under test/{unit,property,chaos}/ whose
// relative imports lead to a changed file, through the whole chain for npm run check, or only the
// files closest to the change for green; read as text with no dependency and no type checker. The
// shell (scripts/affected-tests.ts) finds the change with git and reads them. It also lists the
// src/ files that reach finds no test file for. When each reach runs: docs/design/testing/README.md.

import { posix } from 'node:path';
import { parseArgs } from 'node:util';

/**
 * How far a change reaches: through the whole chain of relative imports (`chain`, npm run check's)
 * or only to the files closest to it (`direct`, green's).
 */
export type Reach = 'chain' | 'direct';

/** Every test file, with why; or the test files the change reaches, sorted, perhaps none. */
export type Affected = { kind: 'all'; why: string } | { kind: 'some'; files: string[] };

/** Whether a path, relative to the checkout with `/`, is a test file npm run check runs. */
export const isTestFile = (path: string): boolean =>
  /^test\/(?:unit|property|chaos)\/.+\.test\.ts$/.test(path);

// Files that set how every test runs.
const reachesEverything = (path: string): boolean =>
  ['package.json', 'package-lock.json', 'tsconfig.json'].includes(path) ||
  path.startsWith('scripts/');

// A shared test helper, which a changed helper reaches the tests through.
const isHelper = (path: string): boolean => path.startsWith('test/helpers/');

// The docs: the pages under docs/ and the top-level *.md files.
const isDocs = (path: string): boolean =>
  path.startsWith('docs/') || (!path.includes('/') && path.endsWith('.md'));

// Whether the file at `at` may read the file at `path`: the package ships no docs, so a src/ file
// never reads one, and one that names a page cites it in a comment.
const mayRead = (at: string, path: string): boolean => !(isDocs(path) && at.startsWith('src/'));

// The JSON schemas scripts/generate-schemas.ts writes from src/schemas/, whose test files import the
// source; only a file that reads the generated ones by path is reached by them.
const isGeneratedSchema = (path: string): boolean => path.startsWith('schemas/');

// A source the generated schemas are written from: a change to it changes what the generator
// writes, so it reaches their readers too, where a forgotten npm run schemas fails (ADR 1833).
const isSchemaSource = (path: string): boolean =>
  path.startsWith('src/schemas/') && path.endsWith('.ts');

// A path that names the generated folder: a `'schemas'` path part, as join() takes it, or a
// `schemas/<name>.json` not under src/. It may find another folder of that name too, which only
// adds a test file, never leaves one out.
const READS_SCHEMAS = /(['"])schemas\1|(?<!src\/)\bschemas\/[\w.-]+\.json/;

// A fixture, or a file that is not TypeScript outside the generated schemas, docs included: tests
// read such a file by its path, so only a text that names it reaches them (ADR 1819, ADR 1828).
const isReadByName = (path: string): boolean =>
  path.startsWith('test/fixtures/') || (!path.endsWith('.ts') && !isGeneratedSchema(path));

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The paths of two segments or more that end `parts`: a test names a file by its path from the
// checkout or from its own folder (`../fixtures/github/x.json`).
const pathTails = (parts: string[]): string[] =>
  parts.slice(0, -1).map((_, i) => parts.slice(i).join('/'));

// The start of a call that takes a path: a quoted name or a template literal in its arguments is a
// path part, while the same text elsewhere (a command name, a string of data) is not one.
// `readFolder` is src/engine/brewery-files.ts's reader of the defaults' folders.
const PATH_FN = '\\b(?:URL|join|resolve|\\w+Sync|readFile|readdir|readFolder)\\(';

// What names a file in a text: a path that ends its path, or its folder's where no name follows
// (`docs/design/engine/git.md` in a comment names another file, not docs/design), or the name of
// the file as one quoted part, or of its folder as one quoted part of a path call, as join() takes
// it (a folder's name alone is too common to count anywhere else), or a folder above it of two
// parts or more as the last quoted parts of a path call (`join(root, 'docs', 'design')`), which
// reads that folder whole. A name that only holds the folder's name is none, and a quoted part may
// find an unrelated one of that name, which only adds a test file, never leaves one out.
const namesOf = (path: string): RegExp => {
  const parts = path.split('/');
  const folder = parts.slice(0, -1);
  const tailOf = (tail: string, after = ''): string =>
    `(?<![\\w.-])${escapeRegExp(tail)}(?![\\w.-]${after})`;
  const paths = [
    ...pathTails(parts).map((tail) => tailOf(tail)),
    ...pathTails(folder).map((tail) => tailOf(tail, '|/[\\w.-]')),
  ];
  const quoted = (name: string, before = ''): string =>
    `${before}(?<=['"])${escapeRegExp(name)}(?=['"])`;
  const names = [
    ...parts.slice(-1).map((name) => quoted(name)),
    ...folder.slice(-1).map((name) => quoted(name, `${PATH_FN}[^;{}]*`)),
  ];
  const joined = folder
    .flatMap((_, i) => pathTails(folder.slice(0, i + 1)))
    .map(
      (tail) =>
        `${PATH_FN}[^;{}]*['"]${tail.split('/').map(escapeRegExp).join(`['"]\\s*,\\s*['"]`)}['"]\\s*,?\\s*\\)`,
    );
  return new RegExp([...paths, ...names, ...joined].join('|'));
};

// What builds the path to a file at run time under a folder above its own, in a path call: a folder
// below the top one as the last quoted part followed by a template literal, or a template literal
// that holds a folder of the path right before a placeholder. No text that names the file can then
// be told from one that reads another.
const computedUnder = (path: string): RegExp | undefined => {
  const folder = path.split('/').slice(0, -1);
  const patterns = folder.slice(0, -1).flatMap((last, i) => {
    const above = folder.slice(0, i + 1);
    return [
      ...(i === 0 ? [] : [`${PATH_FN}[^;{}]*['"]${escapeRegExp(last)}['"]\\s*,\\s*\``]),
      ...above.map(
        (_, j) =>
          `${PATH_FN}[^\`;]*\`[^\`$]*(?<![\\w.-])${escapeRegExp(above.slice(j).join('/'))}/\\$\\{`,
      ),
    ];
  });
  return patterns.length === 0 ? undefined : new RegExp(patterns.join('|'));
};

// The relative specifiers of `… from '<path>'`, `import '<path>'` and `import('<path>')`. It may
// find one in a string or a comment too, which only adds a test file, never leaves one out.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*|\bimport\s*\(\s*)(['"])(\.\.?\/[^'"\n]*)\1/g;

const importsOf = (path: string, text: string): string[] =>
  [...text.matchAll(SPECIFIER)].map((match) => posix.join(posix.dirname(path), match[2] as string));

/** The options of `node scripts/affected-tests.ts`, each false when the command line leaves it out. */
export interface AffectedArgs {
  untested: boolean;
}

/** The options of the command line, without node and the script; it throws on one it does not know. */
export const affectedArgsOf = (argv: readonly string[]): AffectedArgs => {
  const { values } = parseArgs({ args: [...argv], options: { untested: { type: 'boolean' } } });
  return { untested: values.untested === true };
};

// Who imports each file.
const importersIn = (texts: ReadonlyMap<string, string>): Map<string, string[]> => {
  const importers = new Map<string, string[]>();
  for (const [path, text] of texts) {
    for (const imported of importsOf(path, text)) {
      importers.set(imported, [...(importers.get(imported) ?? []), path]);
    }
  }
  return importers;
};

// Green's reach: from a changed helper through the helpers that import it, then one
// step to the files that import a reached file themselves, never through a module between.
const directFrom = (importers: Map<string, string[]>, from: Iterable<string>): Set<string> => {
  const reached = new Set(from);
  for (const path of reached) {
    if (!isHelper(path)) continue;
    for (const importer of importers.get(path) ?? []) if (isHelper(importer)) reached.add(importer);
  }
  for (const path of [...reached]) {
    for (const importer of importers.get(path) ?? []) reached.add(importer);
  }
  return reached;
};

/**
 * The `src/` files, sorted, for which green's direct reach finds no test file: `texts`
 * holds every TypeScript file of the working tree by its path relative to the checkout with `/`.
 * Green runs the whole chain of such a file instead.
 */
export const untestedFiles = (texts: ReadonlyMap<string, string>): string[] => {
  const importers = importersIn(texts);
  return [...texts.keys()]
    .filter(
      (path) => path.startsWith('src/') && ![...directFrom(importers, [path])].some(isTestFile),
    )
    .sort();
};

/**
 * The test files a change reaches: `changed` are the changed paths, relative to the checkout with
 * `/`; `texts` holds every TypeScript file of the working tree by such a path.
 */
export const affectedTests = (
  changed: readonly string[],
  texts: ReadonlyMap<string, string>,
  reach: Reach = 'chain',
): Affected => {
  const everything = changed.find(reachesEverything);
  if (everything !== undefined) return { kind: 'all', why: `${everything} changed` };
  const byName = changed.filter(isReadByName);
  // A builder that names the file too is reached by that name, so only another one leaves its reach
  // unread.
  for (const path of byName) {
    const computed = computedUnder(path);
    const name = namesOf(path);
    const builder =
      computed &&
      [...texts].find(([at, text]) => mayRead(at, path) && computed.test(text) && !name.test(text));
    if (builder !== undefined) {
      return {
        kind: 'all',
        why: `${path} changed: ${builder[0]} builds a path under a folder above it, computed at run time`,
      };
    }
  }
  // Who imports each file, then every file that leads to a changed one.
  const importers = importersIn(texts);
  // Every file that imports one of `from`, and every one that imports those, to the end.
  const chainFrom = (from: Iterable<string>): Set<string> => {
    const reached = new Set(from);
    for (const path of reached) {
      for (const importer of importers.get(path) ?? []) reached.add(importer);
    }
    return reached;
  };
  // A deleted or moved test file is no longer there to run.
  const testsIn = (paths: Iterable<string>): string[] =>
    [...paths].filter((path) => {
      const text = texts.get(path);
      return text !== undefined && isTestFile(path);
    });
  const code = changed.filter((path) => path.endsWith('.ts'));
  // The files that name a changed file, or read the generated schemas when they or their source
  // changed, reach their importers through the chain.
  const names = byName.map((path) => ({ path, name: namesOf(path) }));
  const readsSchemas = changed.some((path) => isGeneratedSchema(path) || isSchemaSource(path));
  const readers = [...texts]
    .filter(
      ([path, text]) =>
        (readsSchemas && READS_SCHEMAS.test(text)) ||
        names.some((changed) => mayRead(path, changed.path) && changed.name.test(text)),
    )
    .map(([path]) => path);
  const files = new Set(testsIn(chainFrom(readers)));
  if (reach === 'chain') {
    for (const file of testsIn(chainFrom(code))) files.add(file);
  } else {
    for (const file of testsIn(directFrom(importers, code))) files.add(file);
    // A changed code file no closest test reaches gets its whole chain, so green never passes a
    // changed file on no test.
    for (const path of code) {
      if (testsIn(directFrom(importers, [path])).length === 0) {
        for (const file of testsIn(chainFrom([path]))) files.add(file);
      }
    }
  }
  return { kind: 'some', files: [...files].sort() };
};
