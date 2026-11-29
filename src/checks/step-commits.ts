// What a step of a batch committed, read with git (ADR 0078): the red proof reads the files the
// proven step changed, and the testsUnchanged guard keeps the lines it added (ADR 0274).

import { type Attempt, type Batch, roundRouteOf, roundStartOf, type Step } from '../engine/fold.ts';
import { ranIn } from '../engine/session-resume.ts';
import { inCurrentRun } from '../engine/task-tree.ts';
import { type DiffFile, parseDiff } from '../formats/unified-diff.ts';
import { lastLine } from '../platform/errors.ts';
import { type GaugeReport, gaugeOf } from '../schemas/out-doc.ts';
import { attemptBranch } from '../workspace/attempt-worktrees.ts';
import type { Git } from '../workspace/git.ts';

/**
 * Where a check step reads the tree it checked: the attempt's branch, which holds the base merge
 * made after the commit the attempt started at, so a read of that commit misses the base's change
 * and reads it back to front against the merged base (ADR 0452).
 */
export const checkedTip = (worktree: { branch: string }): string => `refs/heads/${worktree.branch}`;

type Succeeded = Extract<Attempt, { phase: 'finished' }> & { outcome: { kind: 'succeeded' } };

const succeeded = (attempt: Attempt): attempt is Succeeded =>
  attempt.phase === 'finished' && attempt.outcome.kind === 'succeeded';

/**
 * The commits of step `stepId`: from where its first attempt started to the branch of its latest
 * attempt that succeeded, or of the worktree that attempt resumed in, so a step a route sent back
 * counts its earlier attempts' commits too; undefined when none succeeded, as for a step the batch
 * skipped.
 */
export function stepCommits(
  batch: Batch,
  stepId: string,
): { from: string; to: string } | undefined {
  const step = batch.steps.get(stepId);
  const attempts = [...(step?.attempts.values() ?? [])];
  const from = attempts
    .map((attempt) => (attempt.phase === 'scheduled' ? undefined : attempt.worktree?.commit))
    .find((commit) => commit !== undefined);
  const done = attempts.findLast(succeeded);
  // A resumed attempt committed on the branch of the worktree its session ran in (ADR 0117).
  const ran = step === undefined || done === undefined ? undefined : ranIn(step, done);
  if (from === undefined || ran === undefined) return undefined;
  // Built from the attempt, never the recorded branch (ADR 0037).
  const branch = attemptBranch({ batchId: batch.id, stepId, attempt: ran.attempt });
  return { from, to: `refs/heads/${branch}` };
}

/**
 * Whether attempt `attempt` of step `stepId` is in a round the findings route of a Cellarman sent
 * back (ADR 0474): its own route, or for a retry or an answer that of the attempt it follows, comes
 * from a step `byCellarman` says is the Cellarman's, on findings; it is asked with the recipe that
 * round was scheduled under, which the batch may have left since (`attemptRecipeOf`).
 */
export function sentBackByCellarman(
  batch: Batch,
  stepId: string,
  attempt: number,
  byCellarman: (stepId: string, recipe: string) => boolean,
): boolean {
  const step = batch.steps.get(stepId);
  const route = step === undefined ? undefined : roundRouteOf(step, attempt);
  if (step === undefined || route?.why !== 'findings') return false;
  const recipe = step.attempts.get(roundStartOf(step, attempt))?.recipe ?? batch.recipe?.name ?? '';
  return byCellarman(route.from, recipe);
}

/**
 * The round of step `stepId` its latest success ends, when the Cellarman's findings route sent it
 * back (ADR 0474): the commit its worktree started at, the red tests its first success named, and
 * that first round's own commits, from where its worktree started to the branch it committed on;
 * undefined for any other round, for a round that is its own first round (after a rewind), or when
 * a round's worktree is not known.
 */
export function sentBackRound(
  batch: Batch,
  stepId: string,
  byCellarman: (stepId: string, recipe: string) => boolean,
): { from: string; redTests: readonly string[]; first: { from: string; to: string } } | undefined {
  const step = batch.steps.get(stepId);
  if (step === undefined) return undefined;
  const wins = [...step.attempts.values()].filter(succeeded);
  // The first round of the batch's current run: a success before a rewind belongs to the run before.
  const first = wins.find(({ attempt }) => inCurrentRun(batch, stepId, attempt));
  const done = wins.at(-1);
  // A round that is its own first round has no red tests before it to keep (ADR 0474).
  if (first === undefined || done === undefined || first.attempt === done.attempt) return undefined;
  if (!sentBackByCellarman(batch, stepId, done.attempt, byCellarman)) return undefined;
  const from = startOf(step, done.attempt);
  const firstFrom = startOf(step, first.attempt);
  const ran = ranIn(step, first);
  if (from === undefined || firstFrom === undefined || ran === undefined) return undefined;
  // Built from the attempt, never the recorded branch (ADR 0037).
  const branch = attemptBranch({ batchId: batch.id, stepId, attempt: ran.attempt });
  return {
    from,
    redTests: gaugeOf(first.outcome.output)?.tests ?? [],
    first: { from: firstFrom, to: `refs/heads/${branch}` },
  };
}

/** The commit the worktree of the round attempt `attempt` of `step` is in started at. */
const startOf = (step: Step, attempt: number): string | undefined => {
  const started = step.attempts.get(roundStartOf(step, attempt));
  return started?.phase === 'scheduled' ? undefined : started?.worktree?.commit;
};

/**
 * The tests step `stepId` named in the out doc of its latest attempt that succeeded, the one whose
 * commits `stepCommits` ends at (ADR 0170); undefined when it named none.
 */
export function stepTests(batch: Batch, stepId: string): GaugeReport | undefined {
  const done = [...(batch.steps.get(stepId)?.attempts.values() ?? [])].findLast(succeeded);
  return done === undefined ? undefined : gaugeOf(done.outcome.output);
}

/** More than the runner's default 4 MiB: a large but ordinary change (fixtures, a lock file). */
const MAX_DIFF_BYTES = 16 * 1024 * 1024;

/**
 * The files changed from `from` to `to`, read in `cwd`, the repository's clone, whatever the user's diff settings, in
 * `paths` only when given; or why git could not read them.
 */
export async function readDiff(
  git: Git,
  cwd: string,
  range: { from: string; to: string },
  options: { signal?: AbortSignal; paths?: readonly string[] } = {},
): Promise<{ files: DiffFile[] } | { error: string }> {
  const { signal, paths = [] } = options;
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
  return { files: parseDiff(result.stdout) };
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
