// git on the files of an attempt's worktree (docs/design/engine/worktrees.md): pointed at the
// worktree's record under the clone and the clone's common git directory, never by discovery, with
// no hook or fsmonitor. Git runs only through the injected `Git`, so unit tests pass a fake one.

import { samePath } from '../platform/paths.ts';
import { commonDirOf, inClone } from './clone-git.ts';
import type { Git } from './git.ts';
import { readRecords } from './worktree-records.ts';

export interface WorktreeGitOptions {
  git: Git;
  /** The clone the attempt worktrees are added to: the user's, or the managed one. */
  clone: string;
}

/**
 * git whose working directory is a worktree of the clone. The repository is the worktree's record
 * under the clone: the folder's own .git file, which a brewer can write, is never read. The common
 * git directory is the clone's, whatever the record's commondir file names. A folder the clone has
 * no record of throws before git runs in it.
 */
export const inWorktree = ({ git, clone }: WorktreeGitOptions): Git => {
  const engine = inClone(git);
  const commonDir = commonDirOf(git, clone);
  return async (path, args, options = {}) => {
    const common = await commonDir(options.signal);
    const records = await readRecords(common);
    const found = records.find(({ folder }) => folder !== undefined && samePath(folder, path));
    if (found === undefined) throw new Error(`${clone} has no record of the worktree ${path}`);
    return engine(path, [`--git-dir=${found.dir}`, `--work-tree=${path}`, ...args], {
      ...options,
      env: { ...options.env, GIT_COMMON_DIR: common },
    });
  };
};
