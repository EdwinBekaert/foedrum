// The worktrees the writeLearnings action and the stocktake's findings file write in
// (docs/design/engine/drivers.md): one worktree per branch, in a clone Foedrum fetches before it
// opens one. Git runs only through the injected `Git`, so unit tests pass a fake one.

import type { LearningWorktree } from '../engine/learning-pull-requests.ts';
import type { OwnRemote } from './clone-git.ts';
import type { Git } from './git.ts';

export interface LearningWorktreesOptions {
  git: Git;
  /** Foedrum's work root, outside the Brewery checkout. */
  workRoot: string;
  /** `owner/name` of the repository the learning branches are pushed to. */
  repo: string;
  /** The clone the worktrees are added to: the user's, or the managed one. */
  clone: string;
  /** The remote as Foedrum names it. */
  own: OwnRemote;
  /** The base a branch starts at while the remote has none of its own: `origin/<branch>`. */
  base: string;
}

/** The worktrees of the learning branches of `options.repo`, each branch with its own. */
export const openLearningWorktrees = (_options: LearningWorktreesOptions): LearningWorktree => {
  throw new Error('not implemented');
};
