// The testsUnchanged guard's shell: once a guarded attempt succeeded or ended blocked on
// findings, it reads from git what tests-unchanged.ts decides on. The rules are
// docs/design/checks/red-proof.md's.

import { type AttemptRef, attemptKey } from '../engine/attempt-key.ts';
import { mergedBaseOnLine, mergeResults } from '../engine/base-merge.ts';
import {
  type AttemptEnd,
  type AttemptStart,
  type BrewerRunner,
  leavesCode,
} from '../engine/brewer-runner.ts';
import type { State } from '../engine/fold.ts';
import { TESTS_GUARD_REFUSAL } from '../engine/guard-refusal.ts';
import { ranIn } from '../engine/ran-in.ts';
import type { AttemptProgress } from '../engine/supervisor.ts';
import type { DiffFile } from '../formats/unified-diff.ts';
import { lastLine, messageOf } from '../platform/errors.ts';
import { foldsCase } from '../platform/paths.ts';
import type { MergeResult } from '../schemas/store.ts';
import type { TestMap } from '../schemas/test-map.ts';
import { attemptBranch } from '../workspace/attempt-worktrees.ts';
import { isAncestorIn } from '../workspace/clone-git.ts';
import { type Git, type GitResult, rereadingGit } from '../workspace/git.ts';
import { cut } from './red-proof.ts';
import {
  type CommitRange,
  type Rounds,
  readDiff,
  readRounds,
  spanOf,
  stepCommits,
} from './step-commits.ts';
import { areaOf, type EffectiveModule, effectiveMap, type ReadTestMapAt } from './test-map.ts';
import {
  type BaseMerge,
  changedTestLines,
  guardedFiles,
  olderTestFiles,
  takenByBase,
} from './tests-unchanged.ts';

/** As much as a diff of the step may hold: a test file at the tip is read with the same bound. */
const MAX_TIP_BYTES = 16 * 1024 * 1024;

/** How long one read at the attempt's tip may take. */
const TIP_READ_MS = 10_000;

/** Why git failed: its last line on stderr, or how it ended. */
const failure = (args: string, result: GitResult): string =>
  lastLine(result.stderr) ?? `git ${args} exited with ${result.code ?? result.killed ?? 'no code'}`;

/** The blob of each of `paths` that is a file at `ref`, or why git could not read them. */
async function listTree(
  git: Git,
  cwd: string,
  ref: string,
  paths: readonly string[],
  signal: AbortSignal,
): Promise<{ blobs: Map<string, string> } | { error: string }> {
  const blobs = new Map<string, string>();
  if (paths.length === 0) return { blobs };
  const options = { maxOutputBytes: MAX_TIP_BYTES, timeoutMs: TIP_READ_MS, signal };
  // A brewer names the files: a name that starts with ":" is no pathspec magic.
  const args = ['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', ref, '--', ...paths];
  const listed = await git(cwd, args, options);
  if (listed.code !== 0) return { error: failure('ls-tree', listed) };
  for (const entry of listed.stdout.split('\0')) {
    const [, blob, path] = /^\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(entry) ?? [];
    // A pattern ls-tree matched past the paths asked for is not one of them.
    if (blob === undefined || path === undefined || !paths.includes(path)) continue;
    blobs.set(path, blob);
  }
  return { blobs };
}

/** The text of each of `paths` that is a file at `ref`, or why git could not read them. */
async function readTip(
  git: Git,
  cwd: string,
  ref: string,
  paths: readonly string[],
  signal: AbortSignal,
): Promise<{ files: Map<string, string> } | { error: string }> {
  const files = new Map<string, string>();
  const listed = await listTree(git, cwd, ref, paths, signal);
  if ('error' in listed) return listed;
  const options = { maxOutputBytes: MAX_TIP_BYTES, timeoutMs: TIP_READ_MS, signal };
  for (const [path, blob] of listed.blobs) {
    const read = await git(cwd, ['cat-file', 'blob', blob], options);
    if (read.code !== 0) return { error: failure('cat-file', read) };
    files.set(path, read.stdout);
  }
  return { files };
}

/** The commits on the first-parent line from `from` to `tip`, newest first, each with its parents. */
async function firstParentLine(
  git: Git,
  cwd: string,
  from: string,
  tip: string,
  signal: AbortSignal,
): Promise<{ commits: string[][] } | { error: string }> {
  const options = { maxOutputBytes: MAX_TIP_BYTES, timeoutMs: TIP_READ_MS, signal };
  const args = ['rev-list', '--first-parent', '--parents', `${from}..${tip}`, '--'];
  const listed = await git(cwd, args, options);
  if (listed.code !== 0) return { error: failure('rev-list', listed) };
  const commits = listed.stdout
    .split(/\r?\n/)
    .map((line) => line.trim().split(' '))
    .filter(([commit]) => commit !== undefined && commit !== '');
  return { commits };
}

/**
 * The stretches between merges of an attempt's own commits, so what a merge brought in, such as a
 * fix round's moved base, is not the attempt's.
 */
export async function stretches(
  git: Git,
  cwd: string,
  from: string,
  tip: string,
  signal: AbortSignal,
): Promise<{ ranges: { from: string; to: string }[] } | { error: string }> {
  const line = await firstParentLine(git, cwd, from, tip, signal);
  if ('error' in line) return line;
  const ranges: { from: string; to: string }[] = [];
  let start = from;
  // The oldest first.
  for (const [commit = '', first = '', ...others] of line.commits.reverse()) {
    if (others.length === 0) continue;
    // A merge: the stretch before it, then on from it.
    if (first !== start) ranges.push({ from: start, to: first });
    start = commit;
  }
  ranges.push({ from: start, to: tip });
  return { ranges };
}

/**
 * The files that `ranges`, commits of step `of`, changed, and the stretches read. After a merge
 * of the base before an attempt of the step, only the stretches between merges are read, so what
 * a merge brought in is not the step's.
 */
export async function readStepOwn(
  git: Git,
  cwd: string,
  ledger: State | undefined,
  { batchId, of }: { batchId: string; of: string },
  ranges: readonly CommitRange[],
  signal: AbortSignal,
): Promise<{ files: DiffFile[]; ranges: CommitRange[] } | { error: string }> {
  const merged =
    ledger !== undefined &&
    mergeResults(ledger, batchId).some(
      ({ stepId, merge }) =>
        stepId === of && (merge.merged !== undefined || merge.kept !== undefined),
    );
  const own: CommitRange[] = [];
  for (const range of ranges) {
    const split = merged
      ? await stretches(git, cwd, range.from, range.to, signal)
      : { ranges: [range] };
    if ('error' in split) return split;
    own.push(...split.ranges);
  }
  const read = await readRounds(git, cwd, own, { signal });
  if ('error' in read) return read;
  return { files: read.files, ranges: own };
}

/**
 * Every merge of the base outside the proven step's rounds, with `paths` at its sides: from each
 * round's tip to where the next round started, and from the last round's tip to `tip`. A merge
 * inside a round is read with the round's own diff. A merge is the base's only when its second
 * parent is, or is in, a base tip the ledger recorded (`recorded`), which a brewer's own branch
 * never is; a branch that holds a commit of the proven step is no merge of the base either, which
 * never holds them. A merge of a tip at which the ledger kept a conflict has the files it named as
 * left unmerged.
 */
async function readBaseMerges(
  git: Git,
  cwd: string,
  range: { rounds: Rounds; tip: string },
  recorded: readonly MergeResult[],
  paths: readonly string[],
  signal: AbortSignal,
): Promise<{ merges: BaseMerge[] } | { error: string }> {
  const options = { maxOutputBytes: MAX_TIP_BYTES, timeoutMs: TIP_READ_MS, signal };
  const tips = [...new Set(recorded.map(({ base }) => base))];
  const gauged = spanOf(range.rounds);
  const line: string[][] = [];
  for (const [index, { to }] of range.rounds.entries()) {
    const next = range.rounds[index + 1]?.from ?? range.tip;
    const gap = await firstParentLine(git, cwd, to, next, signal);
    if ('error' in gap) return gap;
    line.push(...gap.commits);
  }
  // Under the guard's own deadline, as every other read of the merges.
  const isIn = isAncestorIn(git, cwd, signal, TIP_READ_MS);
  const holds = (commit: string, of: string) =>
    isIn(commit, of).then(
      (answer) => ({ answer }),
      (error: unknown) => ({ error: messageOf(error) }),
    );
  // The proven step's oldest commit, read once a merge needs it: any branch of the brewer's from a
  // commit of the step holds it.
  let oldest: string | undefined;
  const merges: BaseMerge[] = [];
  for (const [merge = '', first = '', ...others] of line) {
    for (const main of others) {
      if (oldest === undefined) {
        const step = await firstParentLine(git, cwd, gauged.from, gauged.to, signal);
        if ('error' in step) return step;
        // None when the step committed nothing: then the base holds nothing of it.
        oldest = step.commits.at(-1)?.[0] ?? '';
      }
      if (oldest !== '') {
        const held = await holds(oldest, main);
        if ('error' in held) return held;
        if (held.answer) continue;
      }
      let ofBase = false;
      for (const tip of tips) {
        const inTip = await holds(main, tip);
        if ('error' in inTip) return inTip;
        if (inTip.answer) {
          ofBase = true;
          break;
        }
      }
      if (!ofBase) continue;
      const found = await git(cwd, ['merge-base', first, main], options);
      if (found.code !== 0) return { error: failure('merge-base', found) };
      const branched = await readTip(git, cwd, found.stdout.trim(), paths, signal);
      if ('error' in branched) return branched;
      const atMain = await readTip(git, cwd, main, paths, signal);
      if ('error' in atMain) return atMain;
      // The line before the merge and the merge itself, which bound what main took.
      const onLine = await readTip(git, cwd, first, paths, signal);
      if ('error' in onLine) return onLine;
      const atMerge = await readTip(git, cwd, merge, paths, signal);
      if ('error' in atMerge) return atMerge;
      merges.push({
        branched: branched.files,
        main: atMain.files,
        first: onLine.files,
        merged: atMerge.files,
        unmerged: new Set(
          recorded
            .filter(({ base }) => base === main)
            .flatMap(({ kept }) => kept?.files.map(({ path }) => path) ?? []),
        ),
      });
    }
  }
  return { merges };
}

export interface TestsGuardOptions {
  runner: BrewerRunner;
  /** The folded state: the driver's, which has recorded the attempt's start and worktree. */
  state: () => State;
  /** The step whose tests attempt `ref` must keep, when its brewer has the testsUnchanged guard. */
  protects: (ref: AttemptRef) => string | undefined;
  git: Git;
  /**
   * The clone a repository's attempt worktrees are added to, where git reads the commits: never
   * the attempt's worktree, whose `.git` file its brewer can rewrite.
   */
  clone: (repo: string) => string;
  /** A repository's test map by commit. */
  testMap: ReadTestMapAt;
  /** Whose file system's case rule the map's globs are matched by. Default this process's. */
  platform?: NodeJS.Platform;
  /** Default the system clock. */
  clock?: () => Date;
}

export function guardTests(options: TestsGuardOptions): BrewerRunner {
  const { runner, state, protects, clone, testMap, platform, clock = () => new Date() } = options;
  // A read that times out on a busy machine is asked again before the guard blocks the batch.
  const git = rereadingGit(options.git);
  // The attempts whose commits it is reading: it reports their progress, so their leases hold.
  const checking = new Map<string, AttemptProgress>();

  /** `end`, or how the guard ends the attempt instead. */
  const guard = async (
    ref: AttemptRef,
    end: AttemptEnd,
    signal: AbortSignal,
  ): Promise<AttemptEnd> => {
    // A round that ends blocked on findings is read as a success: the Gauger's next round starts at
    // its tip.
    if (!leavesCode(end.ending)) return end;
    const of = protects(ref);
    if (of === undefined) return end;
    const batch = state().batches.get(ref.batchId);
    const step = batch?.steps.get(ref.stepId);
    const current = step?.attempts.get(ref.attempt);
    // Its own worktree, or for a resumed attempt the one its session ran in, whose maker's branch
    // carries the changes of every attempt of that session.
    const ran = step === undefined || current === undefined ? undefined : ranIn(step, current);
    // Without a worktree the attempt changed nothing the guard could read.
    if (batch === undefined || ran === undefined) return end;
    const { worktree } = ran;
    // A step the batch skipped, or that never succeeded, committed no tests to keep.
    const cwd = clone(worktree.repo);
    const unreadable = (error: string): AttemptEnd => {
      const summary = `the guard testsUnchanged cannot read the commits of step ${ref.stepId}: ${error}`;
      return { ...end, ending: { kind: 'blocked', blockerKind: 'environment', summary } };
    };
    let rounds: Rounds | undefined;
    try {
      rounds = await stepCommits(batch, of, isAncestorIn(git, cwd, signal));
    } catch (error) {
      return unreadable(messageOf(error));
    }
    if (rounds === undefined) return end;
    const proven = spanOf(rounds);
    // Its branch, which the task tree carries on whatever HEAD is.
    const tip = `refs/heads/${attemptBranch({ ...ref, attempt: ran.attempt })}`;
    const foldCase = foldsCase(platform);
    const { repo } = worktree;
    const base =
      (await mergedBaseOnLine(state(), batch.id, {
        head: tip,
        isAncestor: isAncestorIn(git, cwd, signal),
      })) ?? batch.starts?.[repo.toLowerCase()]?.commit;
    // Set once git has answered, so a failing answer leaves no attempt reading.
    const key = attemptKey.encode(ref);
    checking.set(key, { lastProgressAt: clock(), turnsWithoutProgress: 0 });
    const keeping = async (): Promise<{ modules: EffectiveModule[] } | { summary: string }> => {
      // The base's map, and the map the proven step committed, which a later attempt cannot narrow.
      const maps: (TestMap | undefined)[] = [];
      for (const commit of [base, proven.to]) {
        const map =
          commit === undefined ? { kind: 'none' as const } : await testMap(repo, commit, signal);
        if (map.kind === 'unreadable') {
          return {
            summary: `the guard testsUnchanged cannot read the test map of ${repo} at ${commit}: ${map.reason}`,
          };
        }
        maps.push(map.kind === 'map' ? map.map : undefined);
      }
      const [atBase, atStep] = maps;
      if (atBase === undefined && atStep === undefined) {
        return {
          summary: `the guard testsUnchanged finds no test map of ${repo} where the batch started or at the tip of step ${of}`,
        };
      }
      // Every module the base lists stays: the guard keeps more, never less, than the map says.
      return { modules: effectiveMap(atBase, atStep, { atBase: [], deleted: [] }, foldCase) };
    };
    try {
      const kept = await keeping();
      if (signal.aborted) return { ...end, ending: { kind: 'cancelled' } };
      if ('summary' in kept) {
        return {
          ...end,
          ending: { kind: 'blocked', blockerKind: 'environment', summary: kept.summary },
        };
      }
      // Never by discovery in the worktree, whose .git file the brewer can rewrite.
      const tests = await readRounds(git, cwd, rounds, { signal });
      if (signal.aborted) return { ...end, ending: { kind: 'cancelled' } };
      if ('error' in tests) return unreadable(tests.error);
      // Each test file as the attempt left it, and as it was where the proven step started, so a
      // later step's own copy of a line may go and an older copy hides no red one.
      const paths = guardedFiles(tests.files, kept.modules, foldCase);
      const files = await readTip(git, cwd, tip, paths, signal);
      const before = 'error' in files ? files : await readTip(git, cwd, proven.from, paths, signal);
      if (signal.aborted) return { ...end, ending: { kind: 'cancelled' } };
      if ('error' in files) return unreadable(files.error);
      if ('error' in before) return unreadable(before.error);
      // A line main changed through a merge of the base, one between the proven step's rounds,
      // before the attempt or inside it, is main's, not the attempt's; so is what a resolution
      // changed in a file its merge left unmerged, whichever attempt concluded it. Only a merge of
      // a base tip the ledger recorded is the base's: the engine writes those, and checks a merge
      // it finds in a worktree against the base tip it fetched.
      const recorded = mergeResults(state(), batch.id).map(({ merge }) => merge);
      const merges = await readBaseMerges(git, cwd, { rounds, tip }, recorded, paths, signal);
      if (signal.aborted) return { ...end, ending: { kind: 'cancelled' } };
      if ('error' in merges) return unreadable(merges.error);
      const left = {
        files: files.files,
        before: before.files,
        takenByBase: takenByBase(merges.merges),
        merges: merges.merges,
      };
      const changed = changedTestLines(tests.files, left, kept.modules, { foldCase });
      const [first] = changed;
      if (first !== undefined) {
        const lines = changed.length === 1 ? 'a line' : `${changed.length} lines`;
        const more = changed.length > 1 ? ` (and ${changed.length - 1} more)` : '';
        const reason = `${TESTS_GUARD_REFUSAL}the attempt changed or removed ${lines} of the tests of step ${of}, ${first.path}: ${cut(first.line)}${more}`;
        // Another attempt starts afresh at the task tree, and may keep the tests.
        return { ...end, ending: { kind: 'failed', retryable: true, reason } };
      }
      if (base === undefined) return end;
      // A test file the base holds is the Gauger's to change.
      const between = await stretches(git, cwd, worktree.commit, tip, signal);
      if (signal.aborted) return { ...end, ending: { kind: 'cancelled' } };
      if ('error' in between) return unreadable(between.error);
      const own = { files: [] as DiffFile[] };
      for (const range of between.ranges) {
        const read = await readDiff(git, cwd, range, { signal });
        if (signal.aborted) return { ...end, ending: { kind: 'cancelled' } };
        if ('error' in read) return unreadable(read.error);
        own.files.push(...read.files);
      }
      // Only the files in a test area are asked for: a large change's paths would pass a command
      // line's length.
      const candidates = [
        ...new Set(own.files.flatMap(({ oldPath, newPath }) => [oldPath, newPath])),
      ].filter(
        (path): path is string =>
          path !== undefined && areaOf(kept.modules, path, foldCase)?.area === 'tests',
      );
      const atBase = await listTree(git, cwd, base, candidates, signal);
      if (signal.aborted) return { ...end, ending: { kind: 'cancelled' } };
      if ('error' in atBase) return unreadable(atBase.error);
      const older = olderTestFiles(own.files, new Set(atBase.blobs.keys()), kept.modules, {
        foldCase,
      });
      const [path] = older;
      if (path === undefined) return end;
      const count = older.length === 1 ? 'a test file' : `${older.length} test files`;
      const more = older.length > 1 ? ` (and ${older.length - 1} more)` : '';
      const reason = `${TESTS_GUARD_REFUSAL}the attempt changed ${count} the batch's base holds, ${path}${more}: a test that must change goes back to the Gauger as a finding`;
      return { ...end, ending: { kind: 'failed', retryable: true, reason } };
    } finally {
      checking.delete(key);
    }
  };

  return {
    start: (attempt: AttemptStart) => {
      const running = runner.start(attempt);
      const stop = new AbortController();
      return {
        ended: running.ended.then((end) => guard(attempt.ref, end, stop.signal)),
        stop: () => {
          stop.abort();
          running.stop();
        },
      };
    },
    progress: (ref) => runner.progress(ref) ?? checking.get(attemptKey.encode(ref)),
  };
}
