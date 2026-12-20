// The decision records a change asks its reader for, read from git in the clone: the list the
// design-conformance lens is given. src/checks/adr-list.ts decides; this reader asks git.

import type { Git } from '../workspace/git.ts';

export interface AdrListSources {
  git: Git;
  /** The clone of a repository, where git reads the change. */
  clone: (repo: string) => string;
}

/**
 * The text of the list for the change of `repo` from the commit `since` to `head`; a failed read
 * throws an error that names the repository.
 */
export const adrListReader =
  (_sources: AdrListSources) =>
  (_repo: string, _since: string, _head: string): Promise<string> =>
    Promise.reject(new Error('not implemented'));
