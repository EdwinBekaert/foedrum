// Brett's mutants run around the brewer runner: once a Brett attempt's session succeeded, each
// mutant is run in a scratch tree and its verdict recorded on the attempt's end. The rules are
// docs/design/recipes/tasting.md's.

import { type AttemptRef, attemptKey } from '../engine/attempt-key.ts';
import { mergedBaseOnLine } from '../engine/base-merge.ts';
import type { AttemptEnd, AttemptStart, BrewerRunner } from '../engine/brewer-runner.ts';
import type { State } from '../engine/fold.ts';
import {
  answeredSurvivorsBefore,
  dismissedSurvivorsBefore,
  judgedMutant,
  type MutantRound,
  mutantRoundBefore,
  mutantRoundSinceMerge,
  survivorsToRunAgain,
} from '../engine/mutant-rounds.ts';
import { ranIn } from '../engine/ran-in.ts';
import type { AttemptProgress } from '../engine/supervisor.ts';
import {
  DISMISSED_AS_EQUIVALENT,
  LEFT_OUT_SAYS,
  survivorFinding,
  survivorsOf,
  survivorText,
} from '../engine/survivors.ts';
import type { DiffFile } from '../formats/unified-diff.ts';
import { lastLine, messageOf } from '../platform/errors.ts';
import { foldsCase } from '../platform/paths.ts';
import {
  type BaselineRecord,
  MAX_MUTANT_TEXT,
  MOST_RECORDED_MUTANTS,
  type MutantRecord,
  type MutantVerdict,
} from '../schemas/events.ts';
import { type MutantEdit, mutantsOf } from '../schemas/out-doc.ts';
import { isAncestorIn } from '../workspace/clone-git.ts';
import type { Git } from '../workspace/git.ts';
import type { CommitTree, TreeEdit } from '../workspace/merge-tree-git.ts';
import type { TestRun, TestRunEnd } from './check-runner.ts';
import { keptName, listable } from './gravity.ts';
import { withoutMoved, withoutMovedAway } from './moved-lines.ts';
import { judgeRun } from './mutant-verdict.ts';
import { type ChangedFile, editFile, isPlainPath, type Mutant, mutantCheck } from './mutants.ts';
import { quoted } from './quoted.ts';
import type { MappedReport } from './red-proof.ts';
import { keptPaths, readColouredDiff, readDiff, readFileAt } from './step-commits.ts';
import { namedTestFiles } from './test-kinds.ts';
import { areaOf, type EffectiveModule, effectiveMap, type ReadTestMapAt } from './test-map.ts';

export interface MutantRunOptions {
  runner: BrewerRunner;
  /** The folded state: the driver's, which has recorded the attempt's start and worktree. */
  state: () => State;
  /** Whether attempt `ref`'s brewer writes the out doc schema `mutants`. */
  mutates: (ref: AttemptRef) => boolean;
  git: Git;
  /** The clone a repository's attempt worktrees are added to, where git reads the change. */
  clone: (repo: string) => string;
  /** A repository's test map by commit. */
  testMap: ReadTestMapAt;
  /** A scratch worktree of a commit of a repository. */
  tree: (repo: string) => CommitTree;
  /** The test check run in a scratch tree. */
  testRun: TestRun;
  /** Whose file system's case rule the map's globs are matched by. Default this process's. */
  platform?: NodeJS.Platform;
  /** Default the system clock. */
  clock?: () => Date;
}

/** How long before the step's deadline the last run must end, so the attempt ends in time. */
export const DEADLINE_MARGIN_MS = 60_000;

/** A mutant's run may take this many times the unmutated run of its files, at least `LEAST_RUN_MS`. */
const RUN_FACTOR = 3;
const LEAST_RUN_MS = 60_000;

/** How long git may take to read a mutant's file, or to answer about one. */
export const READ_MS = 10_000;

/** How a git read of a commit or of a file's kind is bounded: its answer is a line or none. */
export const gitRead = (signal: AbortSignal) => ({
  maxOutputBytes: 1024,
  timeoutMs: READ_MS,
  signal,
});

/** What `git cat-file -t` answers for a path that is no file: a folder, or a submodule's commit. */
const NOT_A_FILE: ReadonlySet<string> = new Set(['tree', 'commit']);

/** The most of a left out file's name that the step's summary holds. */
const MAX_LEFT_OUT_NAME = 100;

/** A test file's name as the step's summary and a mutant's reason say it: cut, and quoted. */
export const nameOf = (file: string): string => quoted(keptName(file, MAX_LEFT_OUT_NAME));

/** Whether `file` can be named to a test run, as a plain path and one word of a command line. */
const nameable = (file: string): boolean => isPlainPath(file) && listable(file);

/** What a run of a mutant says: a verdict of a run, not of the mutant check or of a missing test. */
type RunMutantVerdict = Extract<
  MutantVerdict,
  { kind: 'killed' | 'survived' | 'timedOut' | 'notJudged' }
>;

const notJudged = (why: string): RunMutantVerdict => ({
  kind: 'notJudged',
  why: keptName(why, MAX_MUTANT_TEXT),
});

/**
 * A mutant as the event keeps it, its texts kept as a test's name is; the edit only of a survivor
 * or an unjudged mutant, or of one a round dismissed as equivalent: the ones the pull request, the
 * status comment and the merge brief show.
 */
const recordOf = (
  mutant: MutantEdit,
  line: number,
  verdict: MutantVerdict,
  durationMs = 0,
): MutantRecord => ({
  file: keptName(mutant.file, MAX_MUTANT_TEXT),
  line,
  description: keptName(mutant.description, MAX_MUTANT_TEXT),
  ...(verdict.kind === 'survived' ||
  verdict.kind === 'notJudged' ||
  (verdict.kind === 'invalid' && verdict.reason.startsWith(DISMISSED_AS_EQUIVALENT))
    ? {
        original: keptName(mutant.original, MAX_MUTANT_TEXT),
        replacement: keptName(mutant.replacement, MAX_MUTANT_TEXT),
      }
    : {}),
  verdict,
  durationMs,
});

/** A survivor to run again as the mutant its record holds; none of a record with no edit. */
const againOf = ({ file, line, description, original, replacement }: MutantRecord): MutantEdit[] =>
  original === undefined || replacement === undefined
    ? []
    : [{ file, line, description, original, replacement, tests: [] }];

/** An edit and where, as a record keeps it: two mutants of one are one, with one record. */
const editAt = (line: number, { file, original, replacement }: MutantEdit): string => {
  const texts = [file, original, replacement].map((text) => keptName(text, MAX_MUTANT_TEXT));
  return JSON.stringify([line, ...texts]);
};

/**
 * Each mutant there is to give a verdict on: those Brett proposed, then the survivors to run again
 * that Brett did not propose.
 */
const withAgain = (
  proposed: readonly MutantEdit[],
  sent: MutantRound | undefined,
): MutantEdit[] => {
  const edits = new Set(proposed.map((mutant) => editAt(mutant.line, mutant)));
  const again = sent?.mutants.flatMap(againOf) ?? [];
  return [...proposed, ...again.filter((mutant) => !edits.has(editAt(mutant.line, mutant)))];
};

/** A mutant to judge; one that is a survivor run again, with the line it was recorded on. */
type Checked = { mutant: MutantEdit; recordedAt?: number } & (
  | { unread: string }
  | { verdict: ReturnType<typeof mutantCheck> }
);

/** The edit `checked` applies and where, as a record keeps it; none of one that applies none. */
const appliedBy = (checked: Checked): string | undefined => {
  if (!('verdict' in checked) || !checked.verdict.ok) return undefined;
  return editAt(checked.verdict.line, checked.mutant);
};

/** A run fit to judge mutants against, or why it is not. */
export const baselineOf = (
  run: TestRunEnd,
  name: string,
): { run: Extract<TestRunEnd, { kind: 'ran' }> } | { why: string } => {
  if (run.kind === 'unrun') return { why: `${name} did not run: ${run.why}` };
  return run.reading.result === 'exited'
    ? { run }
    : { why: `${name}'s test check ended ${run.reading.result}` };
};

/** `end` of a blocking step's attempt, blocked with a finding per survivor, as a Taster's are. */
const blockedBySurvivors = (end: AttemptEnd): AttemptEnd => {
  const survivors = survivorsOf(end.mutants);
  if (survivors.length === 0) return end;
  const which = survivors.map((survivor) => survivorText(survivor)).join('; ');
  const summary = `the tests let ${survivors.length === 1 ? 'a mutant' : `${survivors.length} mutants`} survive: ${which}`;
  const findings = survivors.map(survivorFinding);
  return { ...end, ending: { kind: 'blocked', blockerKind: 'findings', summary, findings } };
};

/** Why git failed: its last line on stderr, or how it ended. */
const gitFailed = (stderr: string, code: number | null): string =>
  lastLine(stderr) ?? `git exited with ${code ?? 'no code'}`;

/** Where a test file is checked before a run is given it: the commit's tree, as the map reads it. */
interface TestFileWhere {
  git: Git;
  /** The clone git reads the commit in. */
  cwd: string;
  commit: string;
  modules: readonly EffectiveModule[];
  foldCase: boolean;
  signal: AbortSignal;
}

/** The test files among `paths` that a files-only run names, whatever their module. */
const testFilesIn = (
  { modules, foldCase }: Pick<TestFileWhere, 'modules' | 'foldCase'>,
  paths: readonly string[],
): string[] => [...namedTestFiles(modules, paths, foldCase).values()].flat();

/**
 * Why `file` is no test file a run may be given at the commit, or undefined when it is one: a plain
 * path inside a test area of the map, a file at the commit, and no helper, fixture, data file or
 * test kind. `unchecked` when git did not finish, so nobody checked it.
 */
export async function unusableTest(
  file: string,
  where: TestFileWhere,
): Promise<{ why: string; unchecked: boolean } | undefined> {
  if (!nameable(file))
    return { why: 'not a plain path a command line can carry', unchecked: false };
  const inTests = areaOf(where.modules, file, where.foldCase)?.area === 'tests';
  if (!inTests) return { why: 'outside the test areas of the map', unchecked: false };
  const options = gitRead(where.signal);
  const found = await where.git(where.cwd, ['cat-file', '-t', `${where.commit}:${file}`], options);
  // A git that did not finish has not said the file is missing: that is its own reason.
  if (found.code === null || found.killed !== undefined) {
    const why = `git could not tell if it is in the attempt's commit: ${gitFailed(found.stderr, found.code)}`;
    return { why, unchecked: true };
  }
  if (found.code !== 0) return { why: "not in the attempt's commit", unchecked: false };
  // A folder (`tree`) or a submodule (`commit`) at the path is no test file.
  if (NOT_A_FILE.has(found.stdout.trim())) {
    return { why: "not a file in the attempt's commit", unchecked: false };
  }
  if (testFilesIn(where, [file]).length === 0) {
    const why = 'a helper, a fixture, a data file or a file of a test kind, which no run is given';
    return { why, unchecked: false };
  }
  return undefined;
}

/** What a test run in a scratch tree needs. */
interface TreeRun {
  scratch: CommitTree;
  testRun: TestRun;
  repo: string;
  commit: string;
  modules: readonly EffectiveModule[];
  signal: AbortSignal;
}

/** A run of `files` in a fresh scratch tree, with `edit` in it when there is one. */
export async function runInTree(
  where: TreeRun,
  until: number,
  edit: TreeEdit | undefined,
  files: readonly string[],
): Promise<TestRunEnd> {
  const { scratch, testRun, repo, commit, modules, signal } = where;
  const deadline = new Date(until).toISOString();
  try {
    return await scratch(
      commit,
      (path) => testRun({ repo, path }, modules, deadline, signal, { files }),
      edit === undefined ? { signal } : { signal, edit },
    );
  } catch (error) {
    return { kind: 'unrun', why: `its test run failed: ${messageOf(error)}` };
  }
}

/** The edit of a scratch tree that applies `mutant` to its file as git checked it out. */
export const lineEdit = (mutant: Mutant): TreeEdit => ({
  file: mutant.file,
  // The line edit on the file as git checked it out, so its line endings and encoding stay
  // those of the unmutated tree.
  rewrite: (checkedOut: string): string => {
    const edited = editFile(mutant, checkedOut);
    if (!edited.ok) throw new Error(edited.reason);
    return edited.content;
  },
});

/** An unmutated run, if one could start, and how long a mutant's run against it may take. */
interface Unmutated {
  run: TestRunEnd | undefined;
  budget: number;
}

/**
 * The unmutated run of a set of test files, each set run once: a mutant's run is compared with it
 * and timed by it. A repository without `testFiles` runs the whole check for any set, so its first
 * run is the one baseline of them all. A run ends in time for the attempt to end by its deadline,
 * `lastEnd`, and none starts after that.
 */
export const unmutatedRuns = (
  run: (files: readonly string[]) => Promise<TestRunEnd>,
  clock: () => Date,
  lastEnd: number,
): ((files: readonly string[]) => Promise<Unmutated>) => {
  const unmutated = new Map<string, Unmutated>();
  let wholeCheck: Unmutated | undefined;
  return async (files) => {
    if (wholeCheck !== undefined) return wholeCheck;
    const key = files.join(' ');
    const known = unmutated.get(key);
    if (known !== undefined) return known;
    const started = clock().getTime();
    const ran = started < lastEnd ? await run(files) : undefined;
    const budget = Math.max(LEAST_RUN_MS, RUN_FACTOR * (clock().getTime() - started));
    const found = { run: ran, budget };
    unmutated.set(key, found);
    if (ran?.kind === 'ran' && ran.files === undefined) wholeCheck = found;
    return found;
  };
};

/**
 * What a mutant's `run` says against the unmutated run's reports: its own deadline `until` kills
 * it, the step's, `lastEnd`, says nothing.
 */
export const verdictOfRun = (
  run: TestRunEnd,
  { until, lastEnd }: { until: number; lastEnd: number },
  before: readonly MappedReport[],
  module: string,
): RunMutantVerdict => {
  if (run.kind === 'unrun') return notJudged(run.why);
  const { reading } = run;
  if (reading.result === 'killed' && reading.killed === 'timed-out') {
    return until < lastEnd
      ? { kind: 'timedOut' }
      : notJudged("the step's deadline came before its run ended");
  }
  if (reading.result !== 'exited') return notJudged(`its test check ended ${reading.result}`);
  const judged = judgeRun(before, run.reports, module, reading.exitCode !== 0);
  // A test's name is the run's text: one of blanks only is said so.
  if (judged.kind === 'killed') {
    return { kind: 'killed', by: keptName(judged.by) || '(a name of blanks)' };
  }
  return judged.kind === 'notJudged' ? notJudged(judged.why) : judged;
};

/**
 * The line of the new text that line `line` of the old text is, or undefined when the round removed
 * it. A removed line is skipped by its number, so it never takes the place of an identical one.
 */
const lineNow = (
  line: number,
  oldText: string,
  newText: string,
  added: ReadonlySet<number>,
  removed: ReadonlySet<number>,
): number | undefined => {
  const old = oldText
    .split('\n')
    .map((each, index) => (removed.has(index + 1) ? undefined : each.trim()));
  let from = 0;
  for (const [index, each] of newText.split('\n').entries()) {
    if (added.has(index + 1)) continue;
    const at = old.indexOf(each.trim(), from);
    if (at === -1) continue;
    if (at + 1 === line) return index + 1;
    from = at + 1;
  }
  return undefined;
};

/** What a mutant's change is checked against: the effective map's modules and the changed files. */
interface Change {
  modules: EffectiveModule[];
  files: readonly DiffFile[];
  /** The same files with the moved lines in them: a kept verdict's line is mapped through these. */
  placed: readonly DiffFile[];
  /** The files of the whole batch's change, whose test files run with every mutant. */
  batch: readonly DiffFile[];
  /** Each mutant's file at the commit, or why git could not read it. */
  contents: Map<string, { text: string } | { error: string }>;
}

export function mutated(options: MutantRunOptions): BrewerRunner {
  const { runner, state, mutates, git, clone, testMap, tree, testRun } = options;
  const { clock = () => new Date() } = options;
  const foldCase = foldsCase(options.platform);
  // The attempts whose mutants it runs: the engine's own work, live as long as it lasts, so their
  // leases hold and no test run reads as a stalled brewer.
  const judging = new Set<string>();

  const blobAt = (repo: string, commit: string, file: string, signal: AbortSignal) =>
    readFileAt(git, clone(repo), commit, file, { signal, timeoutMs: READ_MS });

  /**
   * The change to `commit`, or why it cannot be read: a later round's from `since`, else the
   * batch's, and the batch's always, for its test files.
   */
  const changeOf = async (
    batchId: string,
    repo: string,
    commit: string,
    mutants: readonly MutantEdit[],
    signal: AbortSignal,
    merged: string | undefined,
    since?: string,
  ): Promise<Change | { why: string }> => {
    const batch = state().batches.get(batchId);
    const start = merged ?? batch?.starts?.[repo.toLowerCase()]?.commit;
    if (start === undefined) return { why: `the batch has no start in ${repo}` };
    const base = since ?? start;
    const cwd = clone(repo);
    const filesOf = async (
      from: string,
      of: string,
    ): Promise<readonly DiffFile[] | { why: string }> => {
      const diff = await readDiff(git, cwd, { from, to: commit }, { signal, removedAt: true });
      return 'error' in diff
        ? { why: `the change of ${of} cannot be read: ${diff.error}` }
        : diff.files;
    };
    // The round's change first, then the batch's; a batch without a round has the one.
    const roundFiles = since === undefined ? undefined : await filesOf(since, 'the round');
    if (roundFiles !== undefined && 'why' in roundFiles) return roundFiles;
    const batchFiles = await filesOf(start, 'the batch');
    if ('why' in batchFiles) return batchFiles;
    // A line is old code, and no mutant lands on it, only when the round and the batch's whole
    // change both show it as moved: a line the batch wrote stays one when a round moves it.
    const coloured: string[] = [];
    // The read since the round before takes the batch's files alone, by both their paths: a line
    // may have moved out of a file the batch deleted.
    const paths = batchFiles.flatMap(({ oldPath, newPath }) =>
      [oldPath, newPath].filter((path) => path !== undefined),
    );
    for (const from of new Set([base, start])) {
      const only = from === start ? [] : [...new Set(paths)];
      const read = await readColouredDiff(git, cwd, { from, to: commit }, signal, only);
      if ('error' in read) {
        return { why: `the moved lines of the change cannot be read: ${read.error}` };
      }
      coloured.push(read.text);
    }
    const placed = roundFiles ?? batchFiles;
    // A moved block deleted no code where it was, either.
    const files = withoutMovedAway(withoutMoved(placed, ...coloured), ...coloured);
    const [before, after] = [
      await testMap(repo, base, signal),
      await testMap(repo, commit, signal),
    ];
    // Named by where, never by its commit: the event's secret filter leaves a hash out.
    for (const [read, at] of [
      [before, since === undefined ? 'where the batch started' : 'where the round before tested'],
      [after, "at the attempt's commit"],
    ] as const) {
      if (read.kind === 'unreadable') {
        return { why: `the test map of ${repo} ${at} cannot be read: ${read.reason}` };
      }
    }
    if (after.kind !== 'map' && before.kind !== 'map') return { why: `${repo} has no test map` };
    const modules = effectiveMap(
      before.kind === 'map' ? before.map : undefined,
      after.kind === 'map' ? after.map : undefined,
      { atBase: [], deleted: [] },
      foldCase,
    );
    // Only the files a mutant names that the change added a line to are read, by their path at
    // the commit: a name that is no plain path is the mutant check's to refuse.
    const contents = new Map<string, { text: string } | { error: string }>();
    for (const { file } of mutants) {
      if (contents.has(file) || !isPlainPath(file)) continue;
      const changed = files.some(
        ({ newPath, addedAt = [] }) => newPath === file && addedAt.length > 0,
      );
      if (!changed) continue;
      contents.set(file, await blobAt(repo, commit, file, signal));
    }
    return { modules, files, placed, batch: batchFiles, contents };
  };

  /**
   * The verdicts of the round before that a later round keeps, each on the line it is on now, those
   * it dropped, as that round recorded them, and of these the ones whose line's code is gone; or why
   * git could not read a file the round changed.
   */
  const keptOf = async (
    round: MutantRound,
    change: Pick<Change, 'placed'>,
    commit: string,
    signal: AbortSignal,
  ): Promise<
    { kept: MutantRecord[]; dropped: MutantRecord[]; gone: MutantRecord[] } | { why: string }
  > => {
    const kept: MutantRecord[] = [];
    const dropped: MutantRecord[] = [];
    const gone: MutantRecord[] = [];
    const addedTexts = new Set(change.placed.flatMap(({ added }) => added.map((t) => t.trim())));
    // A line the round only moved, within its file or to another, loses its verdict but is not gone:
    // its code is still there to test.
    const drop = (record: MutantRecord, { removed, removedAt }: DiffFile): void => {
      const moved = removed.some(
        (text, at) => removedAt?.[at] === record.line && addedTexts.has(text.trim()),
      );
      dropped.push(record);
      if (!moved) gone.push(record);
    };
    for (const record of round.mutants) {
      // Only a verdict that judged the mutant is one a line keeps.
      if (!judgedMutant(record.verdict)) continue;
      const keptFrom = record.keptFrom ?? round.attempt;
      const touched = change.placed.find(
        ({ newPath, oldPath }) => newPath === record.file || oldPath === record.file,
      );
      // Its run was the round before's, whose receipt has its time: this attempt ran none.
      if (touched === undefined) {
        kept.push({ ...record, keptFrom, durationMs: 0 });
        continue;
      }
      // A file the round deleted or moved holds no line of it.
      if (touched.newPath !== record.file) {
        drop(record, touched);
        continue;
      }
      const old = await blobAt(round.repo, round.commit, record.file, signal);
      // Named by where, never by its commit: the event's secret filter leaves a hash out.
      if ('error' in old) {
        return { why: `${record.file} cannot be read where the round before tested` };
      }
      const now = await blobAt(round.repo, commit, record.file, signal);
      if ('error' in now) return { why: `${record.file} cannot be read at the attempt's commit` };
      const line = lineNow(
        record.line,
        old.text,
        now.text,
        new Set(touched.addedAt),
        new Set(touched.removedAt),
      );
      if (line === undefined) drop(record, touched);
      else kept.push({ ...record, line, keptFrom, durationMs: 0 });
    }
    return { kept, dropped, gone };
  };

  /**
   * The survivors of `sent` to run again, each on the line it is on at `commit`, without those whose
   * line's code is gone since; or why git could not read what changed.
   */
  const onLinesNow = async (
    sent: MutantRound,
    batch: readonly DiffFile[],
    commit: string,
    signal: AbortSignal,
  ): Promise<{ again: { mutant: MutantEdit; recordedAt: number }[] } | { why: string }> => {
    const range = { from: sent.commit, to: commit };
    // A merged base may have brought more than a diff read holds: only these files are read.
    const paths = [...new Set([...keptPaths(batch), ...sent.mutants.map(({ file }) => file)])];
    const since =
      sent.commit === commit
        ? { files: [] }
        : await readDiff(git, clone(sent.repo), range, { signal, paths, removedAt: true });
    if ('error' in since) {
      return { why: `the change since the survivors were found cannot be read: ${since.error}` };
    }
    const again: { mutant: MutantEdit; recordedAt: number }[] = [];
    for (const survivor of sent.mutants) {
      const one = { ...sent, mutants: [survivor] };
      const found = await keptOf(one, { placed: since.files }, commit, signal);
      if ('why' in found) return found;
      if (found.gone.length > 0) continue;
      // A moved block's survivor has no line of its own here: the edit finds it by its text.
      const line = found.kept[0]?.line ?? survivor.line;
      for (const mutant of againOf(survivor)) {
        again.push({ mutant: { ...mutant, line }, recordedAt: survivor.line });
      }
    }
    return { again };
  };

  /**
   * `end` with each mutant's verdict, or as it was for an attempt that runs none; the mutants go
   * into `running` in the order they run, each one judged into `records` as it is, and each run's
   * time into `ranFor` by its mutant's place and each unmutated run's into `baselines` as soon as
   * the run ends, so a throw keeps what ran.
   */
  const judge = async (
    { ref, limits }: AttemptStart,
    end: AttemptEnd,
    signal: AbortSignal,
    running: MutantEdit[],
    records: MutantRecord[],
    ranFor: number[],
    baselines: BaselineRecord[],
  ): Promise<AttemptEnd> => {
    if (end.ending.kind !== 'succeeded' || !mutates(ref)) return end;
    // An out doc whose mutants cannot be read proposes none, as an empty list does.
    const proposed = mutantsOf(end.ending.output) ?? [];
    const earlier = mutantRoundBefore(state(), ref);
    const sent = survivorsToRunAgain(state(), ref);
    const all = withAgain(proposed, sent);
    if (all.length === 0 && earlier === undefined) return end;
    const step = state().batches.get(ref.batchId)?.steps.get(ref.stepId);
    const attempt = step?.attempts.get(ref.attempt);
    // A Brewery order's read-only attempt has checkouts, and no worktree to run. A resumed attempt
    // records none of its own: it runs in the one its session started in.
    const worktree =
      attempt?.phase === 'started' && step !== undefined
        ? ranIn(step, attempt)?.worktree
        : undefined;
    if (attempt === undefined || worktree === undefined) return end;
    const { repo, commit } = worktree;
    // The base merged on the line to the commit; a round from before that merge is no round: the
    // range from it holds the lines the base brought in, so the whole change is tested.
    const isAncestor = isAncestorIn(git, clone(repo), signal);
    const merged = await mergedBaseOnLine(state(), ref.batchId, { head: commit, isAncestor });
    const round = await mutantRoundSinceMerge(earlier, merged, isAncestor);
    if (all.length === 0 && round === undefined) return end;
    const lastEnd = Date.parse(attempt.deadlineAt) - DEADLINE_MARGIN_MS;
    judging.add(attemptKey.encode(ref));
    const ended = (verdicts: readonly MutantRecord[]): AttemptEnd => {
      if (signal.aborted) return { ...end, ending: { kind: 'cancelled' } };
      const judged = { ...end, mutants: verdicts };
      return limits.blocking === true ? blockedBySurvivors(judged) : judged;
    };

    const change = await changeOf(ref.batchId, repo, commit, all, signal, merged, round?.commit);
    const noneJudged = (why: string) =>
      ended(all.map((mutant) => recordOf(mutant, mutant.line, notJudged(why))));
    if ('why' in change) return noneJudged(change.why);
    const keeping =
      round === undefined
        ? { kept: [], dropped: [], gone: [] }
        : await keptOf(round, change, commit, signal);
    if ('why' in keeping) return noneJudged(keeping.why);
    const { kept, dropped, gone } = keeping;
    const located =
      sent === undefined ? { again: [] } : await onLinesNow(sent, change.batch, commit, signal);
    if ('why' in located) return noneJudged(located.why);
    // Each mutant checked against the change: valid ones run.
    const target = {
      inCode: (path: string) => areaOf(change.modules, path, foldCase)?.area === 'code',
      changed: (path: string): ChangedFile | undefined => {
        const read = change.contents.get(path);
        const file = change.files.find(({ newPath }) => newPath === path);
        if (read === undefined || !('text' in read) || file === undefined) return undefined;
        return { content: read.text, added: new Set(file.addedAt) };
      },
    };
    const answered = answeredSurvivorsBefore(state(), ref);
    const dismissed = dismissedSurvivorsBefore(state(), ref);
    const check = (mutant: MutantEdit): Checked => {
      const read = change.contents.get(mutant.file);
      // A file git could not read is neither changed nor unchanged: its mutant is not judged.
      if (read !== undefined && 'error' in read) {
        return { mutant, unread: `${mutant.file} cannot be read: ${read.error}` };
      }
      return { mutant, verdict: mutantCheck(mutant, target) };
    };
    const checked = proposed.map(check);
    for (const { mutant, recordedAt } of located.again) {
      const each = check(mutant);
      // One Brett proposes again runs once, and has one record.
      const applied = appliedBy(each);
      const twin =
        applied === undefined ? undefined : checked.find((other) => appliedBy(other) === applied);
      if (twin === undefined) checked.push({ ...each, recordedAt });
      else twin.recordedAt = recordedAt;
    }
    // The survivors first, so the step's time runs out on a new mutant before one of them; else in
    // Brett's order.
    checked.sort((a, b) => Number(a.recordedAt === undefined) - Number(b.recordedAt === undefined));
    running.push(...checked.map(({ mutant }) => mutant));
    const treeRun = { scratch: tree(repo), testRun, repo, commit, modules: change.modules, signal };

    // The test files the batch added or changed run with every mutant, as the red proof names them:
    // a helper, a fixture or a data file is no test file.
    const where = { git, cwd: clone(repo), commit, modules: change.modules, foldCase, signal };
    const batchTests = testFilesIn(
      where,
      change.batch.flatMap(({ newPath }) =>
        newPath !== undefined && nameable(newPath) ? [newPath] : [],
      ),
    );
    // The files Brett names that no run uses, with why, for the step's summary.
    const leftOut = new Set<string>();
    const usable = new Map<string, boolean>();
    // Of those, the files git could not tell about, by its reason: nobody checked them, so a mutant
    // they leave with no file is not judged, never not covered.
    const unchecked = new Map<string, string>();
    const usableTest = async (file: string): Promise<boolean> => {
      const known = usable.get(file);
      if (known !== undefined) return known;
      const found = await unusableTest(file, where);
      if (found !== undefined) {
        leftOut.add(`${nameOf(file)} (${found.why})`);
        if (found.unchecked) unchecked.set(file, found.why);
      }
      usable.set(file, found === undefined);
      return found === undefined;
    };

    // Each set of files runs unmutated once: the mutant's run is compared with it, and timed by it.
    const unmutatedOf = unmutatedRuns(
      async (files) => {
        const started = clock().getTime();
        const run = await runInTree(treeRun, lastEnd, undefined, files);
        baselines.push({ durationMs: Math.max(0, clock().getTime() - started) });
        return run;
      },
      clock,
      lastEnd,
    );

    for (const each of checked) {
      const { mutant, recordedAt } = each;
      if (signal.aborted) break;
      if ('unread' in each) {
        records.push(recordOf(mutant, mutant.line, notJudged(each.unread)));
        continue;
      }
      const { verdict } = each;
      if (!verdict.ok) {
        const reason = keptName(verdict.reason, MAX_MUTANT_TEXT);
        // A record keeps an edit squeezed and cut, so a survivor's may no longer apply: that says
        // nothing of the tests.
        const said: MutantVerdict =
          recordedAt === undefined
            ? { kind: 'invalid', reason }
            : notJudged(`the survivor's edit cannot be applied again: ${reason}`);
        records.push(recordOf(mutant, mutant.line, said));
        continue;
      }
      // A survivor an earlier round answered is the same file, line, original and replacement.
      const sameEdit = (each: {
        file: string;
        line: number;
        original: string;
        replacement: string;
      }) =>
        each.file === keptName(mutant.file, MAX_MUTANT_TEXT) &&
        // What a round said of a survivor run again names the line it was recorded on.
        each.line === (recordedAt ?? verdict.line) &&
        each.original === keptName(mutant.original, MAX_MUTANT_TEXT) &&
        each.replacement === keptName(mutant.replacement, MAX_MUTANT_TEXT);
      // The same edit at the same line that a round dismissed as equivalent is no mutant: it ran
      // no test, so it never blocks.
      const dismissal = dismissed.find(sameEdit);
      if (dismissal !== undefined) {
        const reason = keptName(`${DISMISSED_AS_EQUIVALENT}${dismissal.why}`, MAX_MUTANT_TEXT);
        records.push(recordOf(mutant, verdict.line, { kind: 'invalid', reason }));
        continue;
      }
      // Its place among the records, where its run's time goes.
      const place = records.length;
      const record = (judged: MutantVerdict) =>
        records.push(recordOf(mutant, verdict.line, judged, ranFor[place]));
      // The test files Brett names, and those a round was found to kill this survivor with,
      // sorted and without repeats, with the batch's. A mutant with none is not covered: no run is
      // spent on it, and it never blocks.
      const claimedTests = answered.flatMap((each) => (sameEdit(each) ? [each.test] : []));
      const named: string[] = [];
      for (const file of [...mutant.tests, ...claimedTests]) {
        if (await usableTest(file)) named.push(file);
      }
      const files = [...new Set([...named, ...batchTests])].sort();
      if (files.length === 0) {
        const unsure = mutant.tests.find((file) => unchecked.has(file));
        // A survivor run again stays one with no test file to catch it.
        record(
          unsure === undefined
            ? { kind: recordedAt === undefined ? 'notCovered' : 'survived' }
            : notJudged(`${nameOf(unsure)}: ${unchecked.get(unsure)}`),
        );
        continue;
      }
      const before = await unmutatedOf(files);
      if (before.run === undefined) {
        record(notJudged("the step's deadline came before the baseline could run"));
        continue;
      }
      const baseline = baselineOf(before.run, 'the baseline');
      if ('why' in baseline) {
        record(notJudged(baseline.why));
        continue;
      }
      const now = clock().getTime();
      if (now >= lastEnd) {
        record(notJudged("the step's deadline came before it could run"));
        continue;
      }
      const until = Math.min(lastEnd, now + before.budget);
      const edit = lineEdit(mutant);
      const module = areaOf(change.modules, mutant.file, foldCase)?.module ?? '';
      const run = await runInTree(treeRun, until, edit, files);
      ranFor[place] = Math.max(0, clock().getTime() - now);
      // A mutant its own test files do not catch survives: a test further off that would catch it is
      // no test of this code.
      record(verdictOfRun(run, { until, lastEnd }, baseline.run.reports, module));
    }
    // The verdicts kept from earlier rounds are cut, oldest first, to what the step's event holds.
    const cut = Math.max(0, kept.length + records.length - MOST_RECORDED_MUTANTS);
    const droppedMutants = gone.map(
      ({ description: _, verdict: _verdict, durationMs: _ms, keptFrom: _from, ...place }) => place,
    );
    const result = {
      ...ended([...kept.slice(cut), ...records]),
      ...(gone.length === 0 ? {} : { droppedMutants }),
    };
    // A round that added no line of code says so, where the step's summary is shown, and when it
    // deleted lines of code, which kept verdicts it dropped.
    const ofCode = change.files.some(
      ({ newPath, addedAt = [] }) =>
        newPath !== undefined && addedAt.length > 0 && target.inCode(newPath),
    );
    const roundOnly = round !== undefined && !ofCode;
    const deletedCode = change.files.some(
      ({ oldPath, removed }) =>
        oldPath !== undefined && removed.length > 0 && target.inCode(oldPath),
    );
    // Each verdict's place as the summary names it, its file cut and on one line.
    const droppedSaid = dropped
      .map(
        ({ file, line }) =>
          `, but the verdict of ${keptName(file, MAX_LEFT_OUT_NAME)}:${line} is dropped`,
      )
      .join('');
    const roundOnlySaid = deletedCode
      ? `the round deleted lines of code and added none: nothing was tested, and the kept verdicts stand${droppedSaid}`
      : 'the round changed no line of code: nothing was tested, and the kept verdicts stand';
    const cutSaid =
      cut === 0 ? '' : ` ${cut} kept verdict${cut === 1 ? ' was' : 's were'} left out.`;
    const leftOutSaid = leftOut.size === 0 ? '' : `${LEFT_OUT_SAYS}${[...leftOut].join(', ')}.`;
    const added = `${cutSaid}${leftOutSaid}`;
    // A blocked step's summary names them too, where its survivors are named.
    if (result.ending.kind === 'blocked' && added !== '') {
      const { ending } = result;
      return { ...result, ending: { ...ending, summary: `${ending.summary}${added}` } };
    }
    if ((!roundOnly && added === '') || result.ending.kind !== 'succeeded') return result;
    const { output } = result.ending;
    // Brett's out doc is an object; any other output is left as it is.
    if (typeof output !== 'object' || output === null || Array.isArray(output)) return result;
    const said = String((output as { summary?: unknown }).summary);
    const summary = roundOnly ? roundOnlySaid : `${said}${added}`;
    return { ...result, ending: { ...result.ending, output: { ...output, summary } } };
  };

  /**
   * `judge`, with a throw (git that cannot start, a test map that cannot be read) recording every
   * proposed mutant not judged, so the attempt keeps its own end and a blocking step blocks
   * nothing: a rejection would end a succeeded attempt blocked by its environment.
   */
  const judged = async (
    start: AttemptStart,
    end: AttemptEnd,
    signal: AbortSignal,
  ): Promise<AttemptEnd> => {
    const running: MutantEdit[] = [];
    const records: MutantRecord[] = [];
    const ranFor: number[] = [];
    const baselines: BaselineRecord[] = [];
    // The unmutated runs go on the end however judging ended.
    const recorded = (judgedEnd: AttemptEnd): AttemptEnd =>
      baselines.length === 0 ? judgedEnd : { ...judgedEnd, baselines };
    try {
      return recorded(await judge(start, end, signal, running, records, ranFor, baselines));
    } catch (error) {
      if (signal.aborted) return { ...end, ending: { kind: 'cancelled' } };
      // A throw before the mutants had an order: nothing ran, and each there is gets a record.
      if (running.length === 0 && end.ending.kind === 'succeeded') {
        const proposed = mutantsOf(end.ending.output) ?? [];
        running.push(...withAgain(proposed, survivorsToRunAgain(state(), start.ref)));
      }
      if (running.length === 0) return end;
      const why = notJudged(`the mutants could not be run: ${messageOf(error)}`);
      // Each mutant is recorded in its order: those that ran keep their time.
      const mutants = running.map((mutant, index) =>
        recordOf(mutant, mutant.line, why, ranFor[index]),
      );
      return recorded({ ...end, mutants });
    }
  };

  return {
    start: (attempt: AttemptStart) => {
      const { ref } = attempt;
      if (!mutates(ref)) return runner.start(attempt);
      const session = runner.start(attempt);
      const stop = new AbortController();
      return {
        ended: session.ended
          .then((end) => judged(attempt, end, stop.signal))
          .finally(() => judging.delete(attemptKey.encode(ref))),
        stop: () => {
          stop.abort();
          session.stop();
        },
      };
    },
    progress: (ref): AttemptProgress | undefined =>
      runner.progress(ref) ??
      (judging.has(attemptKey.encode(ref))
        ? { lastProgressAt: clock(), turnsWithoutProgress: 0 }
        : undefined),
  };
}
