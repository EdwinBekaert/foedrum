// The file of a test whose report names none, as pytest's and xunit's: the one test file of its
// module that its classname fits. The classname is text the code under test can write, so it is only
// compared with the files git lists and never made into a path or a pattern. The rules are
// docs/design/checks/red-proof.md's.

import type { ReportedTest } from '../formats/test-report.ts';
import {
  CLASS_DECLARATION,
  CLASSNAME_SEPARATOR,
  inModuleOf,
  inTestAreas,
  keyOf,
  type MappedReport,
  PATH_CLASSNAME,
} from './red-proof.ts';
import { areaOf, type EffectiveModule } from './test-map.ts';

export interface ClassnameFilesOptions {
  /** The files git lists at the commit the reports were made at. */
  list: () => Promise<{ files: string[] } | { error: string }>;
  /** The text of one of them. */
  read: (path: string) => Promise<{ text: string } | { error: string }>;
  modules: readonly EffectiveModule[];
  foldCase: boolean;
}

/** The test files found, by `placeKey`. */
export type Places = ReadonlyMap<string, string>;

const placeKey = (module: string | undefined, classname: string): string =>
  JSON.stringify([module, classname]);

// The classes pytest writes after a module's dotted path. A module's own name is lower case by
// convention, so a longer classname of a module that is gone is not taken for its package.
const CLASSES = /^(?:\.\p{Lu}[\p{L}\p{N}_]*)+$/u;

/** Whether the dotted `classname` is that of the Python module at `path`, run from any folder. */
const fitsPython = (path: string, classname: string, foldCase: boolean): boolean => {
  if (!path.endsWith('.py')) return false;
  const parts = path.slice(0, -'.py'.length).split('/');
  return parts.some((_, from) => {
    const dotted = parts.slice(from).join('.');
    if (keyOf(classname.slice(0, dotted.length), foldCase) !== keyOf(dotted, foldCase)) {
      return false;
    }
    const rest = classname.slice(dotted.length);
    return rest === '' || CLASSES.test(rest);
  });
};

/** Whether `classname`, a file's path as vitest writes it, names `path`, run from any folder. */
const fitsPath = (path: string, classname: string, foldCase: boolean): boolean =>
  `/${keyOf(path, foldCase)}`.endsWith(`/${keyOf(classname.replaceAll('\\', '/'), foldCase)}`);

/**
 * The file of each classname of `reports` whose test no report places, among the test files of the
 * report's module: the one it names as a path, or as a Python module's dotted path, else the one
 * C# file that declares its class. A classname that fits none or several has no file.
 */
export async function classnameFiles(
  reports: readonly MappedReport[],
  { list, read, modules, foldCase }: ClassnameFilesOptions,
): Promise<{ places: Places } | { error: string }> {
  const wanted = new Map(
    reports.flatMap(({ tests, module }) =>
      tests.flatMap(({ location, classname }) =>
        location === undefined && classname !== undefined
          ? [[placeKey(module, classname), { module, classname }] as const]
          : [],
      ),
    ),
  );
  const places = new Map<string, string>();
  if (wanted.size === 0) return { places };
  const listed = await list();
  if ('error' in listed) return listed;
  const testFiles = listed.files.filter((path) => inTestAreas(modules, path, foldCase));
  const moduleOf = (path: string): string | undefined => areaOf(modules, path, foldCase)?.module;

  /** The classes each C# test file declares, read once and only when a classname needs them. */
  let declared: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  const classesOfFiles = async () => {
    const classes = new Map<string, Set<string>>();
    for (const path of testFiles.filter((each) => each.endsWith('.cs'))) {
      const file = await read(path);
      if ('error' in file) return { error: `${path} cannot be read: ${file.error}` };
      const names = file.text
        .split('\n')
        .flatMap((line) => CLASS_DECLARATION.exec(line)?.[1] ?? []);
      classes.set(path, new Set(names));
    }
    return classes;
  };

  for (const [key, { module, classname }] of wanted) {
    const own = testFiles.filter(inModuleOf(moduleOf, module));
    let found = own.filter((path) =>
      PATH_CLASSNAME.test(classname)
        ? fitsPath(path, classname, foldCase)
        : fitsPython(path, classname, foldCase),
    );
    if (found.length === 0) {
      const classes = declared ?? (await classesOfFiles());
      if ('error' in classes) return classes;
      declared = classes;
      const type = String(classname.split(CLASSNAME_SEPARATOR).at(-1));
      found = own.filter((path) => classes.get(path)?.has(type) === true);
    }
    const [file] = found;
    if (file !== undefined && found.length === 1) places.set(key, file);
  }
  return { places };
}

/** The file `places` holds for a test of `module`'s report that has no location, if any. */
const placeOf = (
  { location, classname }: ReportedTest,
  module: string | undefined,
  places: Places,
): string | undefined =>
  location !== undefined || classname === undefined
    ? undefined
    : places.get(placeKey(module, classname));

/** `reports` with each test that has no location placed in the file `places` holds for it. */
export const placedByClassname = (
  reports: readonly MappedReport[],
  places: Places,
): MappedReport[] =>
  reports.map((report) => ({
    ...report,
    tests: report.tests.map((test) => {
      const file = placeOf(test, report.module, places);
      return file === undefined ? test : { ...test, location: { file } };
    }),
  }));

/**
 * `reports` without the tests a classname places in a file that is none of `changed`: no round can
 * have added a test to such a file, so it is an older one whatever the changed files declare.
 */
export const withoutOlder = (
  reports: readonly MappedReport[],
  places: Places,
  changed: ReadonlySet<string | undefined>,
): MappedReport[] =>
  reports.map((report) => ({
    ...report,
    tests: report.tests.filter((test) => {
      const file = placeOf(test, report.module, places);
      return file === undefined || changed.has(file);
    }),
  }));
