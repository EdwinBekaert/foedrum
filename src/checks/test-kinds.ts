// The test kinds of a check step and a red proof (ADR 0430): which command line runs each kind of
// tests the batch changed a file of, with those files, once the test map's kinds and foedrum.jsonc's
// commands agree. Pure; check-runner.ts and mapped-proof.ts run the lines.

import type { Command } from '../schemas/primitives.ts';
import type { TestMapModule } from '../schemas/test-map.ts';
import {
  isTestSupportFile,
  listable,
  namesTestFile,
  type PlannedCheck,
  type RepositoryChecks,
  testFilesLine,
  unlistable,
} from './gravity.ts';
import { programOfLine } from './test-line.ts';
import {
  areaOf,
  belowTestArea,
  type EffectiveModule,
  type KindFiles,
  kindFiles,
  testGlobs,
} from './test-map.ts';

/** The extension a test glob ends with: a glob ending in `/*.py` gives `py`. */
const GLOB_EXTENSION = /\.(\w+)$/;

/** The programs of a `testFiles` command that is a Python test runner. */
const PYTHON_PROGRAMS = new Set(['pytest', 'python', 'python3']);

/**
 * The extensions of a module's own languages: those its test globs end with, else `py` when the
 * runner of the `testFiles` command is Python's, which tells a language only of a map of one
 * module; none when neither tells (ADR 1507).
 */
const ownExtensions = (module: TestMapModule, pythonRunner: boolean): string[] | undefined => {
  const globbed = testGlobs(module).flatMap((glob) => GLOB_EXTENSION.exec(glob)?.[1] ?? []);
  if (globbed.length > 0) return globbed.map((extension) => extension.toLowerCase());
  return pythonRunner ? ['py'] : undefined;
};

/**
 * The files among `paths` the red proof's files-only run names, by the module whose test area holds
 * each: a file whose name marks a test, or any file of the test area, of the module's own languages
 * when they are known, that is no helper, fixture, mock or data file (a runner given one would
 * report it as a failing test), that is no kind's, as a kind keeps its own run (ADR 0430, ADR 0512,
 * ADR 1345, ADR 1487, ADR 1507).
 */
export const namedTestFiles = (
  modules: readonly EffectiveModule[],
  paths: readonly string[],
  foldCase: boolean,
  testFiles?: string,
): Map<string, string[]> => {
  const byModule = new Map<string, string[]>();
  const program = programOfLine(testFiles ?? '');
  const pythonRunner =
    modules.length === 1 && program !== undefined && PYTHON_PROGRAMS.has(program);
  const languages = new Map(
    modules.map(({ module }) => [module.name, ownExtensions(module, pythonRunner)]),
  );
  for (const path of paths) {
    const area = areaOf(modules, path, foldCase);
    if (area?.area !== 'tests') continue;
    const own = languages.get(area.module);
    if (!namesTestFile(path) && isTestSupportFile(belowTestArea(modules, path, foldCase), own)) {
      continue;
    }
    if (kindFiles(modules, [path], foldCase).some(({ files }) => files.length > 0)) continue;
    byModule.set(area.module, [...(byModule.get(area.module) ?? []), path]);
  }
  return byModule;
};

/** A kind's run: the line that runs the changed test files of the kind, and where it writes its coverage. */
export interface KindRun {
  check: Extract<PlannedCheck, { kind: 'run' }>;
  coverage: KindFiles['coverage'];
}

/**
 * The runs of the kinds `modules` list that `paths` hold test files of: a kind the map lists with
 * no command, or a command no kind lists, blocks the step; a test file a line cannot carry as one
 * word fails it (ADR 0430).
 */
export const planKinds = (
  modules: readonly EffectiveModule[],
  commands: RepositoryChecks['kinds'],
  platform: NodeJS.Platform,
  paths: readonly string[],
  foldCase: boolean,
): { runs: KindRun[] } | { blocked: string } | { failed: string } => {
  const listed = kindFiles(modules, paths, foldCase);
  const unlisted = Object.keys(commands ?? {}).find(
    (name) => !listed.some((each) => each.kind === name),
  );
  if (unlisted !== undefined) {
    return {
      blocked: `checks.kinds of foedrum.jsonc gives a command to the test kind "${unlisted}", which no module of the test map lists (ADR 0430)`,
    };
  }
  // Modules that list one kind name share its one command and its one report: one run holds the
  // changed files of all of them, as a second run would overwrite the first one's report (ADR 0430).
  // One command writes one report, so the modules must name the same one.
  const byKind = new Map<string, KindFiles>();
  for (const each of listed) {
    const have = byKind.get(each.kind);
    if (
      have !== undefined &&
      (have.coverage.format !== each.coverage.format || have.coverage.path !== each.coverage.path)
    ) {
      return {
        blocked: `the test map lists the test kind "${each.kind}" with two coverage entries, and its one command writes one report (ADR 0430)`,
      };
    }
    byKind.set(
      each.kind,
      have === undefined ? each : { ...have, files: [...have.files, ...each.files] },
    );
  }
  const runs: KindRun[] = [];
  for (const { kind, coverage, files } of byKind.values()) {
    const command: Command | undefined = commands?.[kind];
    if (command === undefined) {
      return {
        blocked: `the test map lists the test kind "${kind}", and checks.kinds of foedrum.jsonc gives it no command (ADR 0430)`,
      };
    }
    if (files.length === 0) continue;
    const odd = files.find((file) => !listable(file));
    if (odd !== undefined) return { failed: unlistable(odd) };
    runs.push({
      check: { kind: 'run', command: testFilesLine(command, platform, files) },
      coverage,
    });
  }
  return { runs };
};
