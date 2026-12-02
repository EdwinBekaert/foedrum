// The test kinds of a check step and a red proof (ADR 0430): which command line runs each kind of
// tests the batch changed a file of, with those files, once the test map's kinds and foedrum.jsonc's
// commands agree. Pure; check-runner.ts and mapped-proof.ts run the lines.

import type { Command } from '../schemas/primitives.ts';
import {
  listable,
  type PlannedCheck,
  type RepositoryChecks,
  testFilesLine,
  unlistable,
} from './gravity.ts';
import { type EffectiveModule, type KindFiles, kindFiles } from './test-map.ts';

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
