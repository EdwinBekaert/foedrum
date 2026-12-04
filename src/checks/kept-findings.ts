// Which of a Taster's findings name a place the Gauger's tests guard keeps (ADR 0528): those go back
// to the Gauger, since the Cellarman may not change that place (ADR 0358).

import type { AttemptRef } from '../engine/attempt-key.ts';
import type { BrewerRunner } from '../engine/brewer-runner.ts';
import type { DiffFile } from '../formats/unified-diff.ts';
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
 * or at a line the guard does not keep, is the step's own.
 */
export function gaugerFindings(
  findings: readonly Pick<TastingFinding, 'file' | 'line'>[],
  kept: KeptTests,
): number[] {
  return findings.flatMap(({ file, line }, number) => {
    if (file === undefined) return [];
    const keptLine = line !== undefined && kept.lines.get(file)?.has(line) === true;
    return kept.files.has(file) || keptLine ? [number] : [];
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
}): BrewerRunner {
  const { runner, keptOf } = options;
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
            : { ...end, ending: { ...ending, ofGauger: gaugerFindings(ending.findings, kept) } };
        }),
      };
    },
    progress: (ref) => runner.progress(ref),
  };
}
