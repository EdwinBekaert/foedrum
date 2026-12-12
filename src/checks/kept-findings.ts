// Which of a Taster's findings name a place the Gauger's tests guard keeps: those go back to the
// Gauger, since the Cellarman may not change that place. The rules are
// docs/design/checks/red-proof.md's.

import type { AttemptRef } from '../engine/attempt-key.ts';
import type { BrewerRunner } from '../engine/brewer-runner.ts';
import type { DiffFile } from '../formats/unified-diff.ts';
import { comparedPath, foldsCase } from '../platform/paths.ts';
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
 * The numbers, from 0 and in order, of the `findings` at a place `kept` keeps. A finding's file,
 * which a model wrote, and git's paths are compared in one form (`comparedPath`).
 */
export function gaugerFindings(
  findings: readonly Pick<TastingFinding, 'file' | 'line'>[],
  kept: KeptTests,
  foldCase = false,
): number[] {
  const files = new Set([...kept.files].map((path) => comparedPath(path, foldCase)));
  const lines = new Map(
    [...kept.lines].map(([path, at]) => [comparedPath(path, foldCase), at] as const),
  );
  return findings.flatMap(({ file, line }, number) => {
    if (file === undefined) return [];
    const path = comparedPath(file, foldCase);
    const keptLine = line !== undefined && lines.get(path)?.has(line) === true;
    return files.has(path) || keptLine ? [number] : [];
  });
}

/**
 * What the guard keeps of the Gauger's tests: the test files `held` by the batch's base, and the
 * lines the `red` step's diffs, its rounds one after the other, added to a file `isTest` says is a
 * test file (a file the step deleted or that is no test file keeps no line).
 */
export function keptTestsOf(input: {
  held: ReadonlySet<string>;
  red: readonly DiffFile[];
  isTest: (path: string) => boolean;
}): KeptTests {
  const { held, red, isTest } = input;
  const lines = new Map<string, ReadonlySet<number>>();
  for (const { oldPath, newPath, addedAt = [] } of red) {
    if (newPath === undefined && oldPath !== undefined) lines.delete(oldPath);
    if (newPath !== undefined && isTest(newPath)) {
      lines.set(newPath, new Set([...(lines.get(newPath) ?? []), ...addedAt]));
    }
  }
  return { files: held, lines };
}

/** A runner whose attempt blocked on findings names, in `ofGauger`, those at a kept place. */
export function markGaugerFindings(options: {
  runner: BrewerRunner;
  keptOf: (ref: AttemptRef) => Promise<KeptTests | undefined>;
  /** Whose file system's case rule the findings' files are compared by. Default this process's. */
  platform?: NodeJS.Platform;
}): BrewerRunner {
  const { runner, keptOf, platform } = options;
  const foldCase = foldsCase(platform);
  return {
    start: (attempt) => {
      const running = runner.start(attempt);
      return {
        stop: () => running.stop(),
        ended: running.ended.then(async (end) => {
          const { ending } = end;
          if (
            ending.kind !== 'blocked' ||
            ending.blockerKind !== 'findings' ||
            ending.findings === undefined
          ) {
            return end;
          }
          const kept = await keptOf(attempt.ref);
          return kept === undefined
            ? end
            : {
                ...end,
                ending: { ...ending, ofGauger: gaugerFindings(ending.findings, kept, foldCase) },
              };
        }),
      };
    },
    progress: (ref) => runner.progress(ref),
  };
}
