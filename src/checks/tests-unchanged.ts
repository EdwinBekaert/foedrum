// The testsUnchanged guard, the core (ADR 0017, ADR 0274, ADR 0297): which lines the proven step
// added to a separate test file of the test map an attempt changed or removed, and which separate
// test files the batch's base holds it changed (ADR 0358). Pure; tests-guard.ts reads the diffs
// and the maps.

import type { DiffFile } from '../formats/unified-diff.ts';
import { areaOf, type EffectiveModule } from './test-map.ts';

/** A line of the proven step's tests that an attempt changed or removed, in the file it was in. */
export interface ChangedTestLine {
  path: string;
  line: string;
}

/** How often each line occurs, trimmed. */
function counts(lines: readonly string[]): Map<string, number> {
  const found = new Map<string, number>();
  for (const line of lines) found.set(line.trim(), (found.get(line.trim()) ?? 0) + 1);
  return found;
}

/** How often each line of `text` occurs, trimmed; none for a file that is absent. */
const linesOf = (text: string | undefined) => counts(text?.split(/\r?\n/) ?? []);

/** What a guarded attempt left: each guarded test file's text at its tip, absent where it is gone. */
export interface AttemptTip {
  files: ReadonlyMap<string, string>;
  /** The same files where the proven step started, absent where they were not yet. */
  before: ReadonlyMap<string, string>;
  /** The copies of each line, by file, that main took out through a merge of the base (ADR 0501). */
  takenByBase?: ReadonlyMap<string, ReadonlyMap<string, number>>;
}

/**
 * A merge of the base on the attempt's line: the guarded files where main branched, at main's tip,
 * on the line before the merge, and in the merge commit.
 */
export interface BaseMerge {
  branched: ReadonlyMap<string, string>;
  main: ReadonlyMap<string, string>;
  first: ReadonlyMap<string, string>;
  merged: ReadonlyMap<string, string>;
}

/**
 * The copies of each line of each file that `merges` took out of it (ADR 0501): per merge, how many
 * more copies the file held where main branched than at main's tip (fewer, when main wrote more),
 * and no more than the merge took out of the line's copies (a copy the Gauger and main both took
 * out is gone once), summed over the merges, so a line main rewrote is main's loss and a line main
 * took out and wrote again in a later merge is none. Only a line with copies left over is named. A
 * merge's own resolution of a conflict is no part of it: the merge commit only bounds what main
 * took, never adds to it.
 */
export function takenByBase(merges: readonly BaseMerge[]): Map<string, Map<string, number>> {
  const net = new Map<string, Map<string, number>>();
  for (const { branched, main, first, merged } of merges) {
    for (const path of new Set([...branched.keys(), ...main.keys()])) {
      const was = linesOf(branched.get(path));
      const now = linesOf(main.get(path));
      const before = linesOf(first.get(path));
      const after = linesOf(merged.get(path));
      const lines = net.get(path) ?? new Map<string, number>();
      for (const line of new Set([...was.keys(), ...now.keys()])) {
        const byMain = (was.get(line) ?? 0) - (now.get(line) ?? 0);
        const lost = (before.get(line) ?? 0) - (after.get(line) ?? 0);
        const taken = byMain > 0 ? Math.min(byMain, Math.max(lost, 0)) : byMain;
        lines.set(line, (lines.get(line) ?? 0) + taken);
      }
      net.set(path, lines);
    }
  }
  const taken = new Map<string, Map<string, number>>();
  for (const [path, lines] of net) {
    const lost = new Map([...lines].filter(([, copies]) => copies > 0));
    if (lost.size > 0) taken.set(path, lost);
  }
  return taken;
}

/** The files of `proven` whose every line the map keeps: in a test area of a module, never inline. */
export const guardedFiles = (
  proven: readonly DiffFile[],
  modules: readonly EffectiveModule[],
  foldCase: boolean,
): string[] => [
  ...new Set(
    proven.flatMap(({ newPath }) =>
      // An inline module's tests have no area of their own, so its files read as code.
      newPath !== undefined && areaOf(modules, newPath, foldCase)?.area === 'tests'
        ? [newPath]
        : [],
    ),
  ),
];

/**
 * The lines `proven` added to a separate test file of `modules` that the attempt's tip holds fewer
 * times than the step left them: the copies where it started, plus those it added, less those it
 * removed, so a line the step moved counts once (ADR 0458), and less the copies main took out
 * through a merge of the base (ADR 0501); a file in no test area, or in a module whose tests are
 * inline, keeps none: the test-design lens reads those (ADR 0274).
 */
export function changedTestLines(
  proven: readonly DiffFile[],
  tip: AttemptTip,
  modules: readonly EffectiveModule[],
  { foldCase }: { foldCase: boolean },
): ChangedTestLine[] {
  const guarded = guardedFiles(proven, modules, foldCase);
  const found: ChangedTestLine[] = [];
  for (const path of guarded) {
    const kept = proven
      .flatMap(({ newPath, added }) => (newPath === path ? added : []))
      .map((line) => line.trim())
      .filter((line) => line !== '');
    // The copies the step itself took out of the file, so a line it moved is kept once (ADR 0458).
    const removed = counts(
      proven.flatMap(({ oldPath, removed }) => (oldPath === path ? removed : [])),
    );
    // By what the tip holds against what the step left, so a later step's own copy of a red line
    // may go, and an older copy hides no red one.
    const atTip = linesOf(tip.files.get(path));
    const before = linesOf(tip.before.get(path));
    // What main took out through a merge of the base is not the attempt's to keep, but main can only
    // have taken the copies the step left of those the file held before it, never the step's own
    // (ADR 0501): a line the step moved, whose older copy main deleted, keeps the step's copy.
    const byBase = tip.takenByBase?.get(path);
    const short = new Map(
      [...counts(kept)].map(([line, copies]) => {
        const older = Math.max((before.get(line) ?? 0) - (removed.get(line) ?? 0), 0);
        const left = (before.get(line) ?? 0) + copies - (removed.get(line) ?? 0);
        const held = left - (atTip.get(line) ?? 0) - Math.min(byBase?.get(line) ?? 0, older);
        return [line, held] as const;
      }),
    );
    for (const line of kept) {
      const missing = short.get(line) ?? 0;
      if (missing <= 0) continue;
      short.set(line, missing - 1);
      found.push({ path, line });
    }
  }
  return found;
}

/**
 * The files `attempt` changed or removed that lie in a separate test area of `modules` and that
 * `atBase`, the batch's base, holds: an older test is the Gauger's to change, in a red commit
 * (ADR 0358). New test files, and those only the batch added, change freely.
 */
export const olderTestFiles = (
  attempt: readonly DiffFile[],
  atBase: ReadonlySet<string>,
  modules: readonly EffectiveModule[],
  { foldCase }: { foldCase: boolean },
): string[] => [
  ...new Set(
    attempt
      .flatMap(({ oldPath, newPath }) => [oldPath, newPath])
      .filter((path): path is string => path !== undefined && atBase.has(path))
      // An inline module's tests have no area of their own, so its files read as code.
      .filter((path) => areaOf(modules, path, foldCase)?.area === 'tests'),
  ),
];
