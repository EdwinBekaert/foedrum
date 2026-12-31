// What a step of a batch committed, read with git: the red proof reads the files the proven step
// changed, and the testsUnchanged guard keeps the lines it added. The rules are
// docs/design/checks/red-proof.md's.

import {
  type Attempt,
  type Batch,
  inRewindRound,
  roundRouteOf,
  roundStartOf,
  type Step,
} from '../engine/fold.ts';
import {
  dismissalsOf,
  dismissedAmong,
  latestDismissals,
  survivorRoundOf,
} from '../engine/mutant-rounds.ts';
import { inCurrentRun } from '../engine/task-tree.ts';
import { type DiffFile, parseDiff } from '../formats/unified-diff.ts';
import { lastLine } from '../platform/errors.ts';
import type { MutantRecord, ScheduleRoute } from '../schemas/events.ts';
import { type GaugeReport, gaugeOf } from '../schemas/out-doc.ts';
import type { Git } from '../workspace/git.ts';
import { runsOf } from '../workspace/plan-paths-git.ts';
import { diffArgs } from './adr-list.ts';
import { isCodeFile, namesTestFile } from './gravity.ts';

/**
 * Where a check step reads the tree it checked: the attempt's branch, which holds the base merge
 * made after the attempt's start commit, so it never reads the base's change back to front.
 */
export const checkedTip = (worktree: { branch: string }): string => `refs/heads/${worktree.branch}`;

type Succeeded = Extract<Attempt, { phase: 'finished' }> & { outcome: { kind: 'succeeded' } };

const succeeded = (attempt: Attempt): attempt is Succeeded =>
  attempt.phase === 'finished' && attempt.outcome.kind === 'succeeded';

/** The worktree of the first attempt of step `stepId` that started. */
export const firstWorktree = (batch: Batch, stepId: string) =>
  [...(batch.steps.get(stepId)?.attempts.values() ?? [])]
    .map((attempt) => (attempt.phase === 'scheduled' ? undefined : attempt.worktree))
    .find((each) => each !== undefined);

/** The commits from `from` to `to`: one round of a step. */
export interface CommitRange {
  from: string;
  to: string;
}

/** The rounds of a step, oldest first: at least one. */
export type Rounds = readonly [CommitRange, ...CommitRange[]];

/** Git's answer whether `commit` is on the line to `of`; rejects when git cannot say. */
export type IsAncestor = (commit: string, of: string) => Promise<boolean>;

/**
 * What of `round` a rewind that put the repository at `put` leaves, asked of git: the round is gone
 * when `put` is its start or before it; whole when `put` is at or after its tip; cut at `put` when
 * that lies inside it. When `put` lies on another line than its tip, an earlier rewind cut it: it
 * ends at the latest of the `earlier` rewinds' commits, newest first, that lies inside it on the
 * line to `put`, and is gone when none does.
 */
const leftBy = async (
  { from, to }: CommitRange,
  put: string,
  earlier: readonly string[],
  isAncestor: IsAncestor,
): Promise<CommitRange[]> => {
  if (from === put || !(await isAncestor(from, put))) return [];
  if (await isAncestor(to, put)) return [{ from, to }];
  if (await isAncestor(put, to)) return [{ from, to: put }];
  for (const cut of earlier) {
    if (
      cut !== from &&
      (await isAncestor(from, cut)) &&
      (await isAncestor(cut, to)) &&
      (await isAncestor(cut, put))
    ) {
      return [{ from, to: cut }];
    }
  }
  return [];
};

/**
 * The commits of step `stepId`, one range per round that succeeded: from where the round started to
 * the tip it recorded, which outlives the branches, so the code another step committed between two
 * rounds lies in none; after a rewind, one more range for each round that recorded no tip, to
 * where the next attempt started or the rewind put the batch. The rules are
 * docs/design/checks/red-proof.md's.
 */
export async function stepCommits(
  batch: Batch,
  stepId: string,
  isAncestor: IsAncestor,
): Promise<Rounds | undefined> {
  const step = batch.steps.get(stepId);
  if (step === undefined) return undefined;
  const path = batch.path ?? [];
  const indexOf = (attempt: number) =>
    path.findIndex((each) => each.stepId === stepId && each.attempt === attempt);
  // Where the round of attempt `attempt` started, and where its first attempt lies in the batch's path.
  const placeOf = (attempt: number) => {
    const from = startOf(step, attempt);
    return from === undefined ? undefined : { from, at: indexOf(roundStartOf(step, attempt)) };
  };
  const rounds: (CommitRange & { at: number })[] = [];
  for (const { attempt, tip } of [...step.attempts.values()].filter(succeeded)) {
    const place = placeOf(attempt);
    if (place === undefined || tip === undefined) continue;
    // A round run again from the same commit replaces it and the rounds after it: a rewind dropped them.
    const again = rounds.findIndex((round) => round.from === place.from);
    if (again !== -1) rounds.splice(again);
    rounds.push({ ...place, to: tip });
  }
  // The rounds that ended with no success, or with no tip recorded, and where each one started: a
  // rewind may put the batch past commits of one that no tip ends.
  // One entry per round, at its last attempt: a retry or an answer is no round of its own.
  const unended = new Map<number, { from: string; at: number; index: number }>();
  for (const attempt of step.attempts.values()) {
    if (attempt.phase !== 'finished' || (succeeded(attempt) && attempt.tip !== undefined)) continue;
    const place = placeOf(attempt.attempt);
    if (place === undefined) continue;
    unended.set(roundStartOf(step, attempt.attempt), { ...place, index: indexOf(attempt.attempt) });
  }
  const repo = firstWorktree(batch, stepId)?.repo.toLowerCase();
  // Each rewind's commit for the step's repository, newest first; the latest rewind's decides.
  const shaOf = ({ shas }: Batch['rewinds'][number]) =>
    Object.entries(shas).find(([each]) => each.toLowerCase() === repo)?.[1];
  const last = batch.rewinds.at(-1);
  const put = last === undefined ? undefined : shaOf(last);
  const earlier = batch.rewinds
    .slice(0, -1)
    .map(shaOf)
    .filter((sha): sha is string => sha !== undefined)
    .reverse();
  // The rewound step's next attempt starts at `put`: a round it or an attempt after it began is of
  // the run after the rewind, and git is not asked about it. Before that attempt started, the run
  // before ends where the rewind recorded it.
  const next = batch.rewindAttempt;
  const scheduled = path.findIndex(
    ({ stepId: id, attempt }) => id === next?.stepId && attempt === next.attempt,
  );
  const runBefore = scheduled === -1 ? (batch.runFrom ?? 0) : scheduled;
  const left: CommitRange[] = [];
  const after: CommitRange[] = [];
  for (const { at, ...range } of rounds) {
    if (at >= runBefore) after.push(range);
    else if (put === undefined) left.push(range);
    else left.push(...(await leftBy(range, put, earlier, isAncestor)));
  }
  // Commits of the step that no tip ends and the rewind kept, past the last tip of the run before the
  // rewind, are the step's too: each such round runs from its start to where the next attempt of the
  // path started, so the code of another step after it lies in no range, or to where the rewind put
  // the batch. They come before the rounds of the run after it, which the span ends at.
  const end = left.at(-1)?.to;
  if (put !== undefined && end !== undefined) {
    for (const { from, index } of [...unended.values()].filter((each) => each.at < runBefore)) {
      if (!(await isAncestor(end, from)) || !(await isAncestor(from, put))) continue;
      const next = path
        .slice(index + 1, runBefore)
        .map(({ stepId: id, attempt }) => startedAt(batch.steps.get(id)?.attempts.get(attempt)))
        .find((commit) => commit !== undefined);
      const bounded =
        next !== undefined && (await isAncestor(from, next)) && (await isAncestor(next, put));
      const to = bounded ? next : put;
      // A next attempt that started where the round did leaves the round no commit.
      if (to !== from) left.push({ from, to });
    }
  }
  const [first, ...rest] = [...left, ...after];
  return first === undefined ? undefined : [first, ...rest];
}

/** From the first round's start to the last round's tip: where the step's commits begin and end. */
export const spanOf = ([first, ...rest]: Rounds): CommitRange => ({
  from: first.from,
  to: (rest.at(-1) ?? first).to,
});

/**
 * The route that sent round attempt `attempt` of `step` back, with the attempt of the round it
 * scheduled. A round the red step's failure sent back is the round red refused, with that round's
 * sender: the walk goes back over such rounds to the latest success before each, and ends with no
 * route when none is left. `refused` holds the rounds red refused that it passed, the latest first.
 */
const senderOf = (
  step: Step,
  attempt: number,
  redStepId: string | undefined,
): { route: ScheduleRoute; attempt: number; refused: readonly Succeeded[] } | undefined => {
  let at = attempt;
  const passed: Succeeded[] = [];
  for (;;) {
    const route = roundRouteOf(step, at);
    if (route === undefined) return undefined;
    if (route.why !== 'failed' || route.from !== redStepId) {
      return { route, attempt: at, refused: passed };
    }
    const start = roundStartOf(step, at);
    const refused = [...step.attempts.values()]
      .filter(succeeded)
      .findLast((each) => each.attempt < start);
    if (refused === undefined) return undefined;
    at = refused.attempt;
    passed.push(refused);
  }
};

/**
 * The route that sent back the round the latest success of `stepId` ends, a round the red step
 * `redStepId` refused before it included (`senderOf`); none when no route did.
 */
export function roundSender(
  batch: Batch,
  stepId: string,
  redStepId: string,
): ScheduleRoute | undefined {
  const step = batch.steps.get(stepId);
  const done = [...(step?.attempts.values() ?? [])].findLast(succeeded);
  return step === undefined || done === undefined
    ? undefined
    : senderOf(step, done.attempt, redStepId)?.route;
}

/**
 * Whether the latest round of `rounds`, which starts at `from`, started on code: commits no Gauger
 * round wrote lie between two rounds up to it, since a round that follows a round on code is on code
 * too. A round the red step `redStepId` sent back has the chain of rounds red refused before it,
 * whose first is found by where it started, since a round that commits nothing has no range when
 * the round after it starts at the same commit. No range for it means no round on code.
 */
export function startedOnCode(
  batch: Batch,
  stepId: string,
  rounds: readonly CommitRange[],
  from: string,
  redStepId?: string,
): boolean {
  const step = batch.steps.get(stepId);
  const done = [...(step?.attempts.values() ?? [])].findLast(succeeded);
  const sent =
    step === undefined || done === undefined ? undefined : senderOf(step, done.attempt, redStepId);
  const chainFrom =
    (step === undefined || sent === undefined ? undefined : startOf(step, sent.attempt)) ?? from;
  if (!rounds.some((round) => round.from === chainFrom)) return false;
  const starts = [...rounds.slice(1, -1).map((round) => round.from), from];
  return rounds.slice(0, -1).some(({ to }, index) => to !== starts[index]);
}

/**
 * Whether attempt `attempt`'s round was sent back by a findings route, or by the failed route of the
 * Cellarman's step, the tests guard's hand-over; a round the red step `redStepId` sent back counts as
 * the round red refused. `byCellarman` is asked with the recipe the round was scheduled under, which
 * the batch may have left since.
 */
export function sentBackByCellarman(
  batch: Batch,
  stepId: string,
  attempt: number,
  byCellarman: (stepId: string, recipe: string) => boolean,
  redStepId?: string,
): boolean {
  const step = batch.steps.get(stepId);
  const sent = step === undefined ? undefined : senderOf(step, attempt, redStepId);
  if (step === undefined || sent === undefined) return false;
  if (sent.route.why === 'findings') return true;
  return (
    sent.route.why === 'failed' &&
    byCellarman(sent.route.from, scheduledUnder(batch, step, sent.attempt))
  );
}

/**
 * Whether the route that scheduled the round step `stepId`'s latest success ends came from a step
 * of the Cellarman's: a Taster's or Brett's findings route does not. A round the red step
 * `redStepId` sent back has the sender of the round red refused.
 */
export function sentFromCellarman(
  batch: Batch,
  stepId: string,
  byCellarman: (stepId: string, recipe: string) => boolean,
  redStepId?: string,
): boolean {
  const step = batch.steps.get(stepId);
  const done = [...(step?.attempts.values() ?? [])].filter(succeeded).at(-1);
  if (step === undefined || done === undefined) return false;
  const sent = senderOf(step, done.attempt, redStepId);
  return (
    sent !== undefined && byCellarman(sent.route.from, scheduledUnder(batch, step, sent.attempt))
  );
}

/** The recipe the round of attempt `attempt` was scheduled under, which the batch may have left since. */
const scheduledUnder = (batch: Batch, step: Step, attempt: number): string =>
  step.attempts.get(roundStartOf(step, attempt))?.recipe ?? batch.recipe?.name ?? '';

/**
 * The round of step `stepId` its latest success ends, when it was sent back
 * (`sentBackByCellarman`), with the first round's red tests and commits, which for the first round
 * of a run after a rewind are those of the latest success of the run before; or the round a rewind
 * with a note scheduled, with the red tests of the run before and no first round, since it
 * rewrites that run's tests; else undefined. A rewind's round with no note is named only when
 * `withoutNote` is set, and says `noted: false`: it is the caller's to prove. `redStepId` names the
 * red step, whose own failed route sends a round back as the round red refused.
 */
export function sentBackRound(
  batch: Batch,
  stepId: string,
  byCellarman: (stepId: string, recipe: string) => boolean,
  withoutNote = false,
  redStepId?: string,
): { from: string; redTests: readonly string[]; first?: CommitRange; noted?: false } | undefined {
  const step = batch.steps.get(stepId);
  if (step === undefined) return undefined;
  const wins = [...step.attempts.values()].filter(succeeded);
  // The first round of the batch's current run: a success before a rewind belongs to the run before.
  const first = wins.find(({ attempt }) => inCurrentRun(batch, stepId, attempt));
  const done = wins.at(-1);
  if (first === undefined || done === undefined) return undefined;
  const sent = (from: Succeeded) =>
    sentBackByCellarman(batch, stepId, done.attempt, byCellarman, redStepId)
      ? roundAfter(step, done, from)
      : undefined;
  if (first.attempt !== done.attempt) return sent(first);
  // A round that is its own first round is one a rewind to this step scheduled, which rewrites the
  // run before's tests, or one a route sent back after a rewind to a later step, whose first round is
  // the run before's latest success.
  const before = wins.findLast(({ attempt }) => !inCurrentRun(batch, stepId, attempt));
  if (before === undefined) return undefined;
  return inRewindRound(batch, stepId, done.attempt)
    ? rewoundRound(batch, step, before, done, withoutNote)
    : sent(before);
}

/** The round `done` ends, with the red tests and the commits of `first`, the round it answers. */
const roundAfter = (step: Step, done: Succeeded, first: Succeeded) => {
  const from = startOf(step, done.attempt);
  const firstFrom = startOf(step, first.attempt);
  // The tip it recorded, which outlives the branch the cleanup removes.
  if (from === undefined || firstFrom === undefined || first.tip === undefined) return undefined;
  return {
    from,
    redTests: gaugeOf(first.outcome.output)?.tests ?? [],
    first: { from: firstFrom, to: first.tip },
  };
};

/**
 * The round `done` a rewind scheduled, when that rewind has a note, or with none when `withoutNote`,
 * with the red tests of `before`, the latest success of the run before; else undefined.
 */
const rewoundRound = (
  batch: Batch,
  step: Step,
  before: Succeeded,
  done: Succeeded,
  withoutNote: boolean,
): { from: string; redTests: readonly string[]; noted?: false } | undefined => {
  const from = startOf(step, done.attempt);
  if (from === undefined) return undefined;
  const noted = batch.rewinds.at(-1)?.note !== undefined;
  if (!noted && !withoutNote) return undefined;
  return {
    from,
    redTests: gaugeOf(before.outcome.output)?.tests ?? [],
    ...(noted ? {} : { noted: false }),
  };
};

/** The commit `attempt` started at; undefined when it has not started or has no worktree. */
const startedAt = (attempt: Attempt | undefined): string | undefined =>
  attempt === undefined || attempt.phase === 'scheduled' ? undefined : attempt.worktree?.commit;

/** The commit the worktree of the round attempt `attempt` of `step` is in started at. */
const startOf = (step: Step, attempt: number): string | undefined =>
  startedAt(step.attempts.get(roundStartOf(step, attempt)));

/**
 * The tests step `stepId` named in the out doc of its latest attempt that succeeded, the one whose
 * commits `stepCommits` ends at; undefined when it named none.
 */
export function stepTests(batch: Batch, stepId: string): GaugeReport | undefined {
  const done = [...(batch.steps.get(stepId)?.attempts.values() ?? [])].findLast(succeeded);
  return done === undefined ? undefined : gaugeOf(done.outcome.output);
}

/**
 * The survivors of the mutant step whose findings route sent back the round step `stepId`'s latest
 * success ends, or the round the red step `redStepId` refused that one follows; none for a round
 * any other route sent.
 */
export function survivorsSentBack(
  batch: Batch,
  stepId: string,
  redStepId?: string,
): readonly MutantRecord[] {
  const step = batch.steps.get(stepId);
  const done = [...(step?.attempts.values() ?? [])].findLast(succeeded);
  if (step === undefined || done === undefined) return [];
  const sent = senderOf(step, done.attempt, redStepId);
  if (sent === undefined) return [];
  const ref = { batchId: batch.id, stepId, attempt: sent.attempt };
  return survivorRoundOf(batch, ref)?.survivors ?? [];
}

/**
 * Whether the round step `stepId`'s latest success ends dismissed every survivor the mutant step's
 * findings route sent it back for (as `survivorsSentBack` finds them): the out docs of the round and
 * of the rounds red refused before it have a `dismissed` disposition for each survivor, at its place,
 * for the mutant step or with no step named, each place's from the latest of those rounds that
 * dismisses there. A survivor no test can tell from the code is answered by that reason alone, so
 * the round commits no test.
 */
export function dismissedSurvivorsSentBack(
  batch: Batch,
  stepId: string,
  redStepId?: string,
): boolean {
  const step = batch.steps.get(stepId);
  const done = [...(step?.attempts.values() ?? [])].findLast(succeeded);
  if (step === undefined || done === undefined) return false;
  const sent = senderOf(step, done.attempt, redStepId);
  if (sent === undefined) return false;
  const round = survivorRoundOf(batch, { batchId: batch.id, stepId, attempt: sent.attempt });
  if (round === undefined) return false;
  const given = latestDismissals(
    [...sent.refused.toReversed(), done].map((won) => dismissalsOf(won.outcome.output, round.from)),
  );
  return dismissedAmong(round.survivors, given).length === round.survivors.length;
}

/** More than the runner's default 4 MiB: a large but ordinary change (fixtures, a lock file). */
const MAX_DIFF_BYTES = 16 * 1024 * 1024;

/** `paths` as git takes them after `--`: a name that starts with ":" is no pathspec magic. */
const literally = (paths: readonly string[]): string[] => paths.map((path) => `:(literal)${path}`);

/**
 * The files changed in `range`, read in the clone `cwd` whatever the user's diff settings; or why
 * git could not read them.
 */
export async function readDiff(
  git: Git,
  cwd: string,
  range: CommitRange,
  options: { signal?: AbortSignal; paths?: readonly string[]; removedAt?: boolean } = {},
): Promise<{ files: DiffFile[] } | { error: string }> {
  const { signal, paths = [], removedAt = false } = options;
  const args = [
    '-c',
    'core.quotePath=false',
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    // A committed .gitattributes (`-diff`, `binary`) must not turn the tests into binary files.
    '--text',
    '--no-renames',
    '--unified=0',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    range.from,
    range.to,
    '--',
  ];
  const specs = literally(paths);
  const files: DiffFile[] = [];
  // Many paths go over several calls, as one command line holds only so many. No path is one call,
  // which reads every file.
  for (const run of specs.length === 0 ? [specs] : runsOf(specs)) {
    const result = await git(cwd, [...args, ...run], {
      maxOutputBytes: MAX_DIFF_BYTES,
      ...(signal === undefined ? {} : { signal }),
    });
    if (result.code !== 0) {
      return { error: lastLine(result.stderr) ?? `git exited with ${result.code ?? 'no code'}` };
    }
    files.push(...parseDiff(result.stdout, removedAt));
  }
  return { files };
}

/**
 * The diff of `range` coloured as `diffArgs` fixes, for `withoutMoved` to read, in the clone `cwd`;
 * or why git could not read it.
 */
export async function readColouredDiff(
  git: Git,
  cwd: string,
  range: CommitRange,
  signal: AbortSignal,
  paths: readonly string[] = [],
): Promise<{ text: string } | { error: string }> {
  // Git marks a move only among the files of one call, so paths that need more than one command
  // line are not split: every file is read.
  const runs = runsOf(literally(paths));
  const limit = runs.length === 1 ? ['--', ...runs.flat()] : [];
  // Made as `readDiff` makes the plain read, so both name the same files and lines: a rename is no
  // move and a `-diff` attribute never makes a file binary (`diffArgs` fixes the paths). `diffArgs`
  // ends on one revision, the range's `to` follows it. No context lines, as in the plain read: the
  // line numbers need none, and with the 16 MiB cap shared a change near it must not fail on the
  // colour.
  const args = diffArgs(range.from);
  args.splice(args.indexOf('diff') + 1, 0, '--text', '--no-renames', '--unified=0');
  const result = await git(cwd, [...args, range.to, ...limit], {
    maxOutputBytes: MAX_DIFF_BYTES,
    signal,
  });
  if (result.code !== 0) {
    return { error: lastLine(result.stderr) ?? `git exited with ${result.code}` };
  }
  return { text: result.stdout };
}

/** The files changed in each of `rounds`, one after the other: a file two rounds changed is there twice. */
export async function readRounds(
  git: Git,
  cwd: string,
  rounds: readonly CommitRange[],
  options: Parameters<typeof readDiff>[3] = {},
): Promise<{ files: DiffFile[] } | { error: string }> {
  const files: DiffFile[] = [];
  for (const range of rounds) {
    const read = await readDiff(git, cwd, range, options);
    if ('error' in read) return read;
    files.push(...read.files);
  }
  return { files };
}

/**
 * Which test files at `commit` a run of the `named` ones can load: any whose name marks no test,
 * the named ones, and each that one of these names, as an import does, however many files lie
 * between. A chance mention counts too, which only leaves more tests older.
 */
export async function readLoadable(
  git: Git,
  cwd: string,
  commit: string,
  named: readonly string[],
  isTest: (path: string) => boolean,
  signal: AbortSignal,
): Promise<{ loads: (path: string) => boolean } | { why: string }> {
  const listed = await readFilesAt(git, cwd, commit, signal);
  if ('error' in listed) return { why: `the files at ${commit} cannot be read: ${listed.error}` };
  const code = listed.files.filter((path) => isTest(path) && isCodeFile(path));
  const tests = listed.files.filter((path) => isTest(path) && namesTestFile(path));
  const loaded = new Set([...named, ...code.filter((path) => !namesTestFile(path))]);
  // A set's iteration also reaches what is added to it on the way.
  for (const path of loaded) {
    const read = await readFileIfHeld(git, cwd, commit, path, signal);
    if ('error' in read) return { why: `${path} at ${commit} cannot be read: ${read.error}` };
    for (const test of tests) {
      // An import writes a file's name without its extension.
      const module = test.slice(test.lastIndexOf('/') + 1, test.lastIndexOf('.'));
      if (read.text.includes(module)) loaded.add(test);
    }
  }
  return { loads: (path) => !namesTestFile(path) || loaded.has(path) };
}

/**
 * `texts`, and with them the lines that each merge between `stretches`, an attempt's own commits,
 * added to the files `isTest` names; or why git could not read them. `removed`, when there are any,
 * holds the lines the merges took from those of `held`, the files whose text `texts` holds: a line
 * a merge edited is in `texts` twice. Only the merge's own change is read, so what the attempt
 * wrote before or after it is in none.
 */
export async function withMergeAdditions(
  git: Git,
  cwd: string,
  texts: readonly string[],
  stretches: readonly CommitRange[],
  isTest: (path: string) => boolean,
  signal: AbortSignal,
  held: ReadonlySet<string> = new Set(),
): Promise<{ texts: string[]; removed?: string[] } | { why: string }> {
  const all = [...texts];
  const removed: string[] = [];
  for (const [at, { from: merge }] of stretches.slice(1).entries()) {
    const range = { from: (stretches[at] as CommitRange).to, to: merge };
    let read = await readDiff(git, cwd, range, { signal });
    // A merged base may have brought more than a diff read holds: then only test files are read.
    if ('error' in read) {
      const listed = await readFilesAt(git, cwd, merge, signal);
      if ('error' in listed)
        return { why: `the files at ${merge} cannot be read: ${listed.error}` };
      // A test file the merge deleted is listed only by `held`.
      const paths = [...new Set([...listed.files, ...held])].filter(isTest);
      // A read that names no path reads every file.
      if (paths.length === 0) continue;
      read = await readDiff(git, cwd, range, { signal, paths });
      if ('error' in read) return { why: `the merge at ${merge} cannot be read: ${read.error}` };
    }
    for (const { oldPath = '', newPath = '', added, removed: gone } of read.files) {
      if (isTest(newPath)) all.push(added.join('\n'));
      if (isTest(oldPath) && held.has(oldPath)) removed.push(...gone);
    }
  }
  return removed.length === 0 ? { texts: all } : { texts: all, removed };
}

/**
 * The paths of the files of `diff`, in order, the change leaves in place: each once, and none that
 * a later change in it deleted.
 */
export const keptPaths = (diff: readonly DiffFile[]): string[] => {
  const kept = new Set<string>();
  for (const { oldPath, newPath } of diff) {
    if (oldPath !== undefined) kept.delete(oldPath);
    if (newPath !== undefined) kept.add(newPath);
  }
  return [...kept];
};

/**
 * The text of `path` at `commit`, read in `cwd`, the repository's clone; or why not. With no
 * `timeoutMs`, git's own default ends the read.
 */
export async function readFileAt(
  git: Git,
  cwd: string,
  commit: string,
  path: string,
  { signal, timeoutMs }: { signal?: AbortSignal | undefined; timeoutMs?: number } = {},
): Promise<{ text: string } | { error: string }> {
  const result = await git(cwd, ['cat-file', 'blob', `${commit}:${path}`], {
    maxOutputBytes: MAX_DIFF_BYTES,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(signal === undefined ? {} : { signal }),
  });
  if (result.code !== 0) {
    return { error: lastLine(result.stderr) ?? `git exited with ${result.code}` };
  }
  return { text: result.stdout };
}

/** The paths of every file at `commit`, read in `cwd`, the repository's clone; or why not. */
export async function readFilesAt(
  git: Git,
  cwd: string,
  commit: string,
  signal?: AbortSignal,
): Promise<{ files: string[] } | { error: string }> {
  const result = await git(cwd, ['ls-tree', '-r', '-z', '--name-only', commit, '--'], {
    maxOutputBytes: MAX_DIFF_BYTES,
    ...(signal === undefined ? {} : { signal }),
  });
  if (result.code !== 0) {
    return { error: lastLine(result.stderr) ?? `git exited with ${result.code ?? 'no code'}` };
  }
  return { files: result.stdout.split('\0').filter((path) => path !== '') };
}

/** `readFileAt`, with empty text for a file the commit does not hold. */
export async function readFileIfHeld(
  git: Git,
  cwd: string,
  commit: string,
  path: string,
  signal?: AbortSignal,
): Promise<{ text: string } | { error: string }> {
  const read = await readFileAt(git, cwd, commit, path, { signal });
  if ('text' in read) return read;
  const listed = await readFilesAt(git, cwd, commit, signal);
  return 'files' in listed && !listed.files.includes(path) ? { text: '' } : read;
}
