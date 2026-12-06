// Where a line the Gauger's red step added to a test file is after a later step changed the file,
// so a finding at a line of the tip is read against the lines the guard keeps; and the read of what
// the guard keeps of the Gauger's tests, from git. The rules are docs/design/checks/red-proof.md's.

import type { AttemptRef } from '../engine/attempt-key.ts';
import { mergedBaseOnLine } from '../engine/base-merge.ts';
import type { State } from '../engine/fold.ts';
import { ranIn } from '../engine/session-resume.ts';
import type { DiffFile } from '../formats/unified-diff.ts';
import { foldsCase } from '../platform/paths.ts';
import type { TestMap } from '../schemas/test-map.ts';
import { isAncestorIn } from '../workspace/clone-git.ts';
import type { Git } from '../workspace/git.ts';
import { type KeptTests, keptTestsOf } from './kept-findings.ts';
import { readDiff, readFilesAt, stepCommits } from './step-commits.ts';
import { areaOf, effectiveMap, type ReadTestMapAt } from './test-map.ts';

/**
 * The line `line` of a test file as the red step left it, as it is after a later step's change of
 * the file: moved up by each line the step removed before it, by the line it had before the change
 * (`removedAt`), and then down past each line the step added at or before the place it has by then,
 * by the line it has after the change (`addedAt`). A line removed at `line` itself is not before it.
 */
export function movedLine(
  line: number,
  { removedAt = [], addedAt = [] }: Pick<DiffFile, 'removedAt' | 'addedAt'>,
): number {
  const up = line - removedAt.filter((at) => at < line).length;
  return [...addedAt]
    .sort((a, b) => a - b)
    .reduce((moved, at) => (at <= moved ? moved + 1 : moved), up);
}

export interface KeptTestsSources {
  state: () => State;
  /** The step whose tests the findings of attempt `ref` may go back for, or none. */
  provenOf: (ref: AttemptRef) => string | undefined;
  git: Git;
  /** The clone of a repository, where git reads its commits. */
  clone: (repo: string) => string;
  testMap: ReadTestMapAt;
  /** Whose file system's case rule the map's globs are matched by. Default this process's. */
  platform?: NodeJS.Platform;
}

/**
 * What the tests guard keeps of the Gauger's tests, as attempt `ref` sees them at its worktree's
 * start: the test files of the map the batch's base holds, and the lines the proven step
 * added, moved through what changed since its tip. Undefined when `ref` has no proven step to go
 * back to, or git or a map cannot be read: its findings then keep to the step's own route.
 */
export function keptTestsReader(
  sources: KeptTestsSources,
): (ref: AttemptRef) => Promise<KeptTests | undefined> {
  const { state, provenOf, git, clone, testMap, platform } = sources;
  return async (ref) => {
    const batch = state().batches.get(ref.batchId);
    const step = batch?.steps.get(ref.stepId);
    const attempt = step?.attempts.get(ref.attempt);
    const of = provenOf(ref);
    const ran = step === undefined || attempt === undefined ? undefined : ranIn(step, attempt);
    const proven = batch === undefined || of === undefined ? undefined : stepCommits(batch, of);
    if (ran === undefined || proven === undefined) return undefined;
    const { repo } = ran.worktree;
    const cwd = clone(repo);
    // The base the batch has on the line to the attempt's tree, whose test files are the Gauger's to
    // change, as the guard reads it: the one it merged, else where it started.
    let base: string | undefined;
    try {
      base =
        (await mergedBaseOnLine(state(), ref.batchId, {
          head: ran.worktree.commit,
          isAncestor: isAncestorIn(git, cwd),
        })) ?? batch?.starts?.[repo.toLowerCase()]?.commit;
    } catch {
      // Git could not say which merge is on the line: its findings keep to the step's own route.
      return undefined;
    }
    if (base === undefined) return undefined;
    const maps: (TestMap | undefined)[] = [];
    for (const commit of [base, proven.to]) {
      const map = await testMap(repo, commit);
      if (map.kind === 'unreadable') return undefined;
      maps.push(map.kind === 'map' ? map.map : undefined);
    }
    const [atBase, atStep] = maps;
    const foldCase = foldsCase(platform);
    const modules = effectiveMap(atBase, atStep, { atBase: [], deleted: [] }, foldCase);
    const isTest = (path: string): boolean => areaOf(modules, path, foldCase)?.area === 'tests';
    const [files, red, since] = await Promise.all([
      readFilesAt(git, cwd, base),
      readDiff(git, cwd, proven),
      readDiff(git, cwd, { from: proven.to, to: ran.worktree.commit }, { removedAt: true }),
    ]);
    if ('error' in files || 'error' in red || 'error' in since) return undefined;
    const kept = keptTestsOf({ held: new Set(files.files.filter(isTest)), red: red.files, isTest });
    // A file keeps the lines it had where the red step left it, each moved by what a later step
    // removed before it: the file the later step changed is read by its old path.
    const lines = new Map(
      [...kept.lines].map(([path, at]) => {
        const changed = since.files.find(({ oldPath }) => oldPath === path);
        return [path, new Set([...at].map((line) => movedLine(line, changed ?? {})))] as const;
      }),
    );
    return { files: kept.files, lines };
  };
}
