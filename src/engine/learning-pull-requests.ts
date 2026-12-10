// The writeLearnings action as the driver runs it: the accepted changes of a learning list
// (learning-changes.ts) are written to a worktree of each destination at its base, the repository's
// afterRules run over them, and the result is committed, pushed and opened as one pull request, each
// step a ledger effect found by its key, so a kill between them never pushes twice or opens two pull
// requests (I4).

import type { ExecProcess } from '../platform/processes.ts';
import type { RepositorySetup } from '../schemas/brewery-config.ts';
import type { AttemptRef } from './attempt-key.ts';
import type { Env } from './brewer-env.ts';
import type { DriverActions } from './driver.ts';
import type { State } from './fold.ts';
import type { ChangedFile, LearningChanges } from './learning-changes.ts';
import type { BranchPush, PullRequestHost } from './pull-request-actions.ts';

/** The worktrees of one destination's clone, each at the tip of the destination's base. */
export interface LearningWorktree {
  /**
   * The worktree of the branch `branch` made at the tip of the base, by its path; the same path for
   * a branch whose worktree is there already.
   */
  open(branch: string, signal?: AbortSignal): Promise<string>;
  /** Writes `files` into the worktree at `path`, making their folders. */
  write(path: string, files: readonly ChangedFile[], signal?: AbortSignal): Promise<void>;
  /**
   * Commits every change in the worktree at `path`, the files written and the files afterRules made,
   * with `message`; the commit's full sha, or the one the branch is at when nothing changed.
   */
  commit(path: string, message: string, signal?: AbortSignal): Promise<string>;
}

/** A repository, or the Brewery, a learning change is written to. */
export interface LearningDestination {
  /** `owner/name`: where the branch is pushed and the pull request opened. */
  repo: string;
  /** The branch the pull request goes into, as the remote names it (`main`). */
  base: string;
  worktree: LearningWorktree;
  push: BranchPush;
  /** The command line that runs in the worktree after the files are written; none runs without it. */
  afterRules?: RepositorySetup;
}

export interface LearningPullRequestsOptions {
  /** The Brewery as a destination: the change `repo: 'brewery'` goes here. */
  brewery: LearningDestination;
  /** The target repositories, which a change names by their `owner/name`. */
  repositories: readonly LearningDestination[];
  host: PullRequestHost;
  /** What starts afterRules; a fake one in unit tests. */
  exec: ExecProcess;
  platform: NodeJS.Platform;
  /** The environment afterRules runs in. */
  env: Env;
  now: () => Date;
  /** The changes the answered list of the attempt `ref`'s batch makes, over the bases it reads. */
  plan: (state: State, ref: AttemptRef) => LearningChanges;
}

/** The writeLearnings action's effects and ending, for the driver. */
export const learningPullRequestActions = (
  _options: LearningPullRequestsOptions,
): DriverActions => {
  throw new Error('not implemented');
};
