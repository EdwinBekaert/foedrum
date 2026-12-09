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
import { inCurrentRun } from '../engine/task-tree.ts';
import { type DiffFile, parseDiff } from '../formats/unified-diff.ts';
import { lastLine } from '../platform/errors.ts';
import { type GaugeReport, gaugeOf } from '../schemas/out-doc.ts';
import type { Git } from '../workspace/git.ts';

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

/**
 * The commits of step `stepId`, from where its first attempt started to the tip its latest success
 * recorded, which outlives the branches; a success before the latest rewind ends where the rewind
 * put the repository, as a person may rewind past its tip.
 */
export function stepCommits(
  batch: Batch,
  stepId: string,
): { from: string; to: string } | undefined {
  const attempts = [...(batch.steps.get(stepId)?.attempts.values() ?? [])];
  const worktree = firstWorktree(batch, stepId);
  const from = worktree?.commit;
  const done = attempts.findLast(succeeded);
  const rewound =
    done === undefined || inCurrentRun(batch, stepId, done.attempt)
      ? undefined
      : Object.entries(batch.rewinds.at(-1)?.shas ?? {}).find(
          ([repo]) => repo.toLowerCase() === worktree?.repo.toLowerCase(),
        )?.[1];
  const to = rewound ?? done?.tip;
  return from === undefined || to === undefined ? undefined : { from, to };
}

/**
 * Whether attempt `attempt`'s round was sent back by a findings route, or by the failed route of the
 * Cellarman's step, the tests guard's hand-over. `byCellarman` is asked with the recipe the round
 * was scheduled under, which the batch may have left since.
 */
export function sentBackByCellarman(
  batch: Batch,
  stepId: string,
  attempt: number,
  byCellarman: (stepId: string, recipe: string) => boolean,
): boolean {
  const step = batch.steps.get(stepId);
  const route = step === undefined ? undefined : roundRouteOf(step, attempt);
  if (step === undefined || route === undefined) return false;
  if (route.why === 'findings') return true;
  const recipe = step.attempts.get(roundStartOf(step, attempt))?.recipe ?? batch.recipe?.name ?? '';
  return route.why === 'failed' && byCellarman(route.from, recipe);
}

/**
 * The round of step `stepId` its latest success ends, when it was sent back
 * (`sentBackByCellarman`), with the first round's red tests and commits; or the round a rewind with
 * a note scheduled (ADR 1639), with the red tests of the run before and no first round, since it
 * rewrites that run's tests; else undefined.
 */
export function sentBackRound(
  batch: Batch,
  stepId: string,
  byCellarman: (stepId: string, recipe: string) => boolean,
): { from: string; redTests: readonly string[]; first?: { from: string; to: string } } | undefined {
  const step = batch.steps.get(stepId);
  if (step === undefined) return undefined;
  const wins = [...step.attempts.values()].filter(succeeded);
  // The first round of the batch's current run: a success before a rewind belongs to the run before.
  const first = wins.find(({ attempt }) => inCurrentRun(batch, stepId, attempt));
  const done = wins.at(-1);
  if (first === undefined || done === undefined) return undefined;
  // A round that is its own first round has no red tests before it to keep, but a rewound one's run
  // before.
  if (first.attempt === done.attempt) return rewoundRound(batch, step, wins, done);
  if (!sentBackByCellarman(batch, stepId, done.attempt, byCellarman)) return undefined;
  const from = startOf(step, done.attempt);
  const firstFrom = startOf(step, first.attempt);
  // The tip it recorded, which outlives the branch the cleanup removes.
  if (from === undefined || firstFrom === undefined || first.tip === undefined) return undefined;
  return {
    from,
    redTests: gaugeOf(first.outcome.output)?.tests ?? [],
    first: { from: firstFrom, to: first.tip },
  };
}

/**
 * The round `done` ends, when a rewind with a note scheduled it, with the red tests of the latest
 * success of the run before; else undefined.
 */
const rewoundRound = (
  batch: Batch,
  step: Step,
  wins: readonly Succeeded[],
  done: Succeeded,
): { from: string; redTests: readonly string[] } | undefined => {
  const before = wins.findLast(({ attempt }) => !inCurrentRun(batch, step.id, attempt));
  const from = startOf(step, done.attempt);
  if (before === undefined || from === undefined) return undefined;
  if (batch.rewinds.at(-1)?.note === undefined) return undefined;
  if (!inRewindRound(batch, step.id, done.attempt)) return undefined;
  return { from, redTests: gaugeOf(before.outcome.output)?.tests ?? [] };
};

/** The commit the worktree of the round attempt `attempt` of `step` is in started at. */
const startOf = (step: Step, attempt: number): string | undefined => {
  const started = step.attempts.get(roundStartOf(step, attempt));
  return started?.phase === 'scheduled' ? undefined : started?.worktree?.commit;
};

/**
 * The tests step `stepId` named in the out doc of its latest attempt that succeeded, the one whose
 * commits `stepCommits` ends at; undefined when it named none.
 */
export function stepTests(batch: Batch, stepId: string): GaugeReport | undefined {
  const done = [...(batch.steps.get(stepId)?.attempts.values() ?? [])].findLast(succeeded);
  return done === undefined ? undefined : gaugeOf(done.outcome.output);
}

/** More than the runner's default 4 MiB: a large but ordinary change (fixtures, a lock file). */
const MAX_DIFF_BYTES = 16 * 1024 * 1024;

/**
 * The files changed in `range`, read in the clone `cwd` whatever the user's diff settings; or why
 * git could not read them.
 */
export async function readDiff(
  git: Git,
  cwd: string,
  range: { from: string; to: string },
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
    // A brewer names the files: a name that starts with ":" is no pathspec magic.
    ...paths.map((path) => `:(literal)${path}`),
  ];
  const result = await git(cwd, args, {
    maxOutputBytes: MAX_DIFF_BYTES,
    ...(signal === undefined ? {} : { signal }),
  });
  if (result.code !== 0) {
    return { error: lastLine(result.stderr) ?? `git exited with ${result.code ?? 'no code'}` };
  }
  return { files: parseDiff(result.stdout, removedAt) };
}

/** The paths of the files of `diff` the change leaves in place: those it did not delete. */
export const keptPaths = (diff: readonly DiffFile[]): string[] =>
  diff.flatMap(({ newPath }) => (newPath === undefined ? [] : [newPath]));

/** The text of `path` at `commit`, read in `cwd`, the repository's clone; or why not. */
export async function readFileAt(
  git: Git,
  cwd: string,
  commit: string,
  path: string,
  signal?: AbortSignal,
): Promise<{ text: string } | { error: string }> {
  const result = await git(cwd, ['cat-file', 'blob', `${commit}:${path}`], {
    maxOutputBytes: MAX_DIFF_BYTES,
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
