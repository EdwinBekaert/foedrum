// Where a new attempt's worktree starts: at the batch's task tree, the commits of the steps before
// it, or for the step a red proof proves, at the tip of a later round that ended blocked on
// findings. Pure; the worktree manager resolves the revision after its fetch.

import { attemptBranch } from '../workspace/attempt-worktrees.ts';
import { type Batch, onFindings } from './fold.ts';
import { ranIn } from './ran-in.ts';

// GitHub names are case-insensitive.
export const sameRepo = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * The revision a new attempt of `batch` in `repository` starts at: the base, the branch of the
 * task tree's attempt, or the commit of its rewind. Throws with the reason when the task tree is
 * not in that repository.
 */
export const taskTreeStart = (
  batch: Batch,
  repository: { readonly repo: string; readonly base: string },
): string => {
  const { taskTree } = batch;
  if (taskTree === undefined) return repository.base;
  switch (taskTree.kind) {
    case 'attempt': {
      if (!sameRepo(taskTree.repo, repository.repo)) {
        throw new Error(
          `the task tree of batch ${batch.id} is in ${taskTree.repo}, not ${repository.repo}`,
        );
      }
      // Built from the attempt, never the recorded branch.
      const { stepId, attempt } = taskTree;
      return `refs/heads/${attemptBranch({ batchId: batch.id, stepId, attempt })}`;
    }
    case 'fixed': {
      if (!sameRepo(taskTree.repo, repository.repo)) {
        throw new Error(
          `the task tree of batch ${batch.id} is in ${taskTree.repo}, not ${repository.repo}`,
        );
      }
      return taskTree.commit;
    }
    case 'rewound': {
      const found = Object.entries(taskTree.shas).find(([repo]) => sameRepo(repo, repository.repo));
      if (found === undefined) {
        throw new Error(`the rewind of batch ${batch.id} names no commit of ${repository.repo}`);
      }
      return found[1];
    }
    default: {
      const unknown: never = taskTree;
      throw new Error(`Unknown task tree ${JSON.stringify(unknown)}`);
    }
  }
};

/**
 * Whether attempt `attempt` of `stepId` started after the first `before` attempts of the batch's
 * path; an attempt of a batch with no path did.
 */
export const ranAfter = (batch: Batch, stepId: string, attempt: number, before = 0): boolean => {
  const at = batch.path?.findIndex((each) => each.stepId === stepId && each.attempt === attempt);
  return at === undefined || at >= before;
};

/**
 * Whether attempt `attempt` of `stepId` ran in the batch's current run: an attempt before the
 * latest rewind or recipe choice belongs to the run before it.
 */
export const inCurrentRun = (batch: Batch, stepId: string, attempt: number): boolean =>
  ranAfter(batch, stepId, attempt, batch.runFrom);

/**
 * The latest attempt of the batch's current run that ended blocked on findings and recorded a
 * tip, after the task tree's attempt: the code a brewer committed before it asked for a test to
 * change. Its end passed the tests guard, which reads a blocked end like a success. A round of
 * `provenStepId` itself is never one: no tests guard reads the step that proves the tests.
 */
const blockedAfterTaskTree = (
  batch: Batch,
  provenStepId: string,
  repository: { readonly repo: string },
): { stepId: string; attempt: number } | undefined => {
  const path = batch.path ?? [];
  const { taskTree } = batch;
  // A pushed fix holds the code of every attempt before it.
  const treeAt =
    taskTree?.kind === 'attempt'
      ? path.findIndex(
          ({ stepId, attempt }) => stepId === taskTree.stepId && attempt === taskTree.attempt,
        )
      : taskTree?.kind === 'fixed'
        ? taskTree.after - 1
        : -1;
  for (const each of path.slice(Math.max(batch.runFrom ?? 0, treeAt + 1)).reverse()) {
    const step = batch.steps.get(each.stepId);
    const attempt = step?.attempts.get(each.attempt);
    if (
      step === undefined ||
      each.stepId === provenStepId ||
      attempt?.phase !== 'finished' ||
      !onFindings(attempt.outcome) ||
      attempt.tip === undefined
    ) {
      continue;
    }
    const ran = ranIn(step, attempt);
    return ran !== undefined && sameRepo(ran.worktree.repo, repository.repo)
      ? { stepId: each.stepId, attempt: ran.attempt }
      : undefined;
  }
  return undefined;
};

/**
 * The revision a new attempt of `batch` starts at: the task tree, the latest code. For the step a
 * red proof proves (`proven`), the tip of a later round that ended blocked on findings instead, so
 * its commits are held.
 */
export const attemptStart = (
  batch: Batch,
  stepId: string,
  repository: { readonly repo: string; readonly base: string },
  proven: boolean,
): string => {
  if (!proven) return taskTreeStart(batch, repository);
  const blocked = blockedAfterTaskTree(batch, stepId, repository);
  if (blocked === undefined) return taskTreeStart(batch, repository);
  // Built from the attempt, never the recorded branch.
  return `refs/heads/${attemptBranch({ batchId: batch.id, ...blocked })}`;
};
