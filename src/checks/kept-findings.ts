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
 * The numbers, from 0 and in order, of the `findings` whose file and line `kept` keeps: a line of a
 * file in `kept.files`, or a line in `kept.lines` of its file. A finding with no file, or in a file
 * or at a line the guard does not keep, is the step's own. A finding's file, which a model wrote,
 * and git's paths are compared in one form (`comparedPath`), `foldCase` where the file system takes
 * two cases for one file.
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
 * lines the `red` step's diff added to a file `isTest` says is a test file (a file the step deleted
 * or that is no test file keeps no line).
 */
export function keptTestsOf(input: {
  held: ReadonlySet<string>;
  red: readonly DiffFile[];
  isTest: (path: string) => boolean;
}): KeptTests {
  const { held, red, isTest } = input;
  const lines = new Map<string, ReadonlySet<number>>();
  for (const { newPath, addedAt } of red) {
    if (newPath !== undefined && isTest(newPath)) lines.set(newPath, new Set(addedAt));
  }
  return { files: held, lines };
}

/**
 * A runner whose attempt that ends blocked on findings names, in `ofGauger`, the findings
 * `gaugerFindings` finds in the `kept` tests `keptOf` reads for it; any other end, and an attempt
 * `keptOf` knows no kept tests for, passes as the runner ended it.
 */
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
