// A repository's recipes, brewers and lenses, read from git's objects at a commit in the clone,
// never from a worktree. Nothing calls it yet.

import type { ProjectFiles } from '../engine/project-files.ts';
import type { Git } from './git.ts';

/** The files under `.foedrum/` of `clone` at `commit`, a full commit sha. */
export type ReadProjectFiles = (
  clone: string,
  commit: string,
  signal?: AbortSignal,
) => Promise<ProjectFiles>;

export function projectFilesReader(_git: Git): ReadProjectFiles {
  throw new Error('not implemented');
}
