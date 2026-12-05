// Which test files a change reaches (ADR 0241): the test files under test/{unit,property,chaos}/
// whose relative imports lead to a changed file, through the whole chain for npm run check, or
// only the files closest to the change for green (ADR 0540); read as text with no dependency and
// no type checker. The shell (scripts/affected-tests.ts) finds the change with git and reads them.
// It also lists the src/ files that reach finds no test file for (ADR 1385a).

import { posix } from 'node:path';
import { parseArgs } from 'node:util';

/**
 * How far a change reaches: through the whole chain of relative imports (`chain`, npm run check's)
 * or only to the files closest to it (`direct`, green's, ADR 0540).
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

// A shared test helper, which a changed helper reaches the tests through (ADR 0515, ADR 0540).
const isHelper = (path: string): boolean => path.startsWith('test/helpers/');

const isDocs = (path: string): boolean =>
  path.startsWith('docs/') || (!path.includes('/') && path.endsWith('.md'));

// The JSON schemas scripts/generate-schemas.ts writes from src/schemas/, whose test files import the
// source; only a file that reads the generated ones by path is reached by them (ADR 0525).
const isGeneratedSchema = (path: string): boolean => path.startsWith('schemas/');

// A path that names the generated folder: a `'schemas'` path part, as join() takes it, or a
// `schemas/<name>.json` not under src/. It may find another folder of that name too, which only
// adds a test file, never leaves one out.
const READS_SCHEMAS = /(['"])schemas\1|(?<!src\/)\bschemas\/[\w.-]+\.json/;

// The relative specifiers of `… from '<path>'`, `import '<path>'` and `import('<path>')`. It may
// find one in a string or a comment too, which only adds a test file, never leaves one out.
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*|\bimport\s*\(\s*)(['"])(\.\.?\/[^'"\n]*)\1/g;

const importsOf = (path: string, text: string): string[] =>
  [...text.matchAll(SPECIFIER)].map((match) => posix.join(posix.dirname(path), match[2] as string));

/**
 * Whether a file, by its path and text, is a test against the installed `claude` (ADR 0057): an
 * integration test that imports the real-claude helper.
 */
export const isRealClaudeTest = (path: string, text: string): boolean =>
  /^test\/integration\/.+\.test\.ts$/.test(path) &&
  importsOf(path, text).includes('test/helpers/real-claude.ts');

/** The options of `node scripts/affected-tests.ts`, each false when the command line leaves it out. */
export interface AffectedArgs {
  realClaude: boolean;
  all: boolean;
  untested: boolean;
}

/**
 * The options of the command line, without node and the script; it throws on one it does not know,
 * and on --untested together with --real-claude or --all, which it would drop.
 */
export const affectedArgsOf = (argv: readonly string[]): AffectedArgs => {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      'real-claude': { type: 'boolean' },
      all: { type: 'boolean' },
      untested: { type: 'boolean' },
    },
  });
  if (values.untested === true) {
    for (const other of ['real-claude', 'all'] as const) {
      if (values[other] === true) throw new Error(`--untested cannot go with --${other}`);
    }
  }
  return {
    realClaude: values['real-claude'] === true,
    all: values.all === true,
    untested: values.untested === true,
  };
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

// Green's reach (ADR 0540): from a changed helper through the helpers that import it, then one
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
 * The `src/` files, sorted, for which green's direct reach (ADR 0540) finds no test file: `texts`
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
 * `/`; `texts` holds every TypeScript file of the working tree by such a path; `isTest` says which
 * of them are the test files to reach, npm run check's by default.
 */
export const affectedTests = (
  changed: readonly string[],
  texts: ReadonlyMap<string, string>,
  isTest: (path: string, text: string) => boolean = isTestFile,
  reach: Reach = 'chain',
): Affected => {
  const everything = changed.find(reachesEverything);
  if (everything !== undefined) return { kind: 'all', why: `${everything} changed` };
  // Tests read such files by path: fixtures, TypeScript ones too, and every other file outside docs
  // and the generated schemas, which reach only the files that read them (ADR 0525).
  const byPath = changed.find(
    (path) =>
      path.startsWith('test/fixtures/') ||
      (!path.endsWith('.ts') && !isDocs(path) && !isGeneratedSchema(path)),
  );
  if (byPath !== undefined) {
    return {
      kind: 'all',
      why: `${byPath} changed: a fixture or a file that is not TypeScript, which tests read by path`,
    };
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
      return text !== undefined && isTest(path, text);
    });
  const code = changed.filter((path) => path.endsWith('.ts'));
  // The files that read the generated schemas reach their importers through the chain (ADR 0525).
  const readers = changed.some(isGeneratedSchema)
    ? [...texts].filter(([, text]) => READS_SCHEMAS.test(text)).map(([path]) => path)
    : [];
  const files = new Set(testsIn(chainFrom(readers)));
  if (reach === 'chain') {
    for (const file of testsIn(chainFrom(code))) files.add(file);
  } else {
    for (const file of testsIn(directFrom(importers, code))) files.add(file);
    // A changed code file no closest test reaches gets its whole chain, so green never passes a
    // changed file on no test (ADR 0540).
    for (const path of code) {
      if (testsIn(directFrom(importers, [path])).length === 0) {
        for (const file of testsIn(chainFrom([path]))) files.add(file);
      }
    }
  }
  return { kind: 'some', files: [...files].sort() };
};
