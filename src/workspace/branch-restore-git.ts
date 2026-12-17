// Puts files of an attempt's branch back as the base has them, in a commit of their own
// (ADR 1896), the shell: git in the repository's clone, on an index file of its own, so no worktree
// is read or written and no hook runs. Git runs only through the injected `Git`, so unit tests pass
// a fake one.

import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { isAttemptBranch } from './attempt-commits-git.ts';
import { aborts, commonDirOf, fullSha, gitOutput, inClone } from './clone-git.ts';
import type { Git } from './git.ts';

export interface BranchRestoreOptions {
  git: Git;
  /** The clone the attempt worktrees are added to: the user's, or the managed one. */
  clone: string;
  /** The name of each call's index file; default a random UUID. */
  id?: () => string;
}

/** Who makes the commit: Foedrum, so the user's configuration need not name one. */
const FOEDRUM = {
  GIT_AUTHOR_NAME: 'Foedrum',
  GIT_AUTHOR_EMAIL: 'foedrum@localhost',
  GIT_COMMITTER_NAME: 'Foedrum',
  GIT_COMMITTER_EMAIL: 'foedrum@localhost',
};

/** An entry `update-index --index-info` reads as a removal. */
const REMOVED = `0 ${'0'.repeat(40)}`;
const HEADS = 'refs/heads/';

/** Throws unless `revision` is `refs/heads/<attempt branch>`, the only task tree text goes back on. */
export const assertAttemptBranch = (revision: string): string => {
  const branch = revision.slice(HEADS.length);
  if (!revision.startsWith(HEADS) || !isAttemptBranch(branch)) {
    throw new Error(`${JSON.stringify(revision)} is no attempt branch`);
  }
  return branch;
};

/**
 * Commits on the attempt branch `revision` (`refs/heads/<branch>`) the files `paths` as the commit
 * `base` has them, a file it lacks removed, and moves the branch to that commit. Nothing is
 * committed when the files are as `base` has them already, so a repeat changes nothing.
 */
export const openBranchRestore = ({ git, clone, id = randomUUID }: BranchRestoreOptions) => {
  const local = inClone(git);
  const commonDir = commonDirOf(git, clone);
  return async (
    revision: string,
    base: string,
    paths: readonly string[],
    message: string,
    signal?: AbortSignal,
  ): Promise<void> => {
    assertAttemptBranch(revision);
    const opened = aborts(signal);
    const read = (args: readonly string[], env: Readonly<Record<string, string>> = {}) =>
      gitOutput(local, clone, args, { ...opened, env });
    const tip = fullSha((await read(['rev-parse', '--verify', `${revision}^{commit}`])).trim());
    const indexFile = join(await commonDir(signal), `foedrum-restore-${id()}.index`);
    const env = { GIT_INDEX_FILE: indexFile };
    try {
      await read(['read-tree', tip], env);
      // The base's entry of each path, as git reads it: never a pathspec with magic.
      const listed = await read(['ls-tree', '-z', '--full-tree', fullSha(base), '--', ...paths], {
        GIT_LITERAL_PATHSPECS: '1',
      });
      const entries = new Map<string, string>();
      for (const line of listed.split('\0')) {
        const tab = line.indexOf('\t');
        const [mode, , object] = line.slice(0, tab).split(' ');
        if (tab >= 0) entries.set(line.slice(tab + 1), `${mode} ${object}`);
      }
      const info = paths.map((path) => `${entries.get(path) ?? REMOVED}\t${path}\0`).join('');
      await gitOutput(local, clone, ['update-index', '-z', '--index-info'], {
        ...opened,
        env,
        stdin: info,
      });
      const tree = (await read(['write-tree'], env)).trim();
      if (tree === (await read(['rev-parse', `${tip}^{tree}`])).trim()) return;
      const made = await read(['commit-tree', tree, '-p', tip, '-m', message], FOEDRUM);
      // Only from the tip the tree was made from: a branch moved meanwhile is no one's to lose.
      await read(['update-ref', revision, fullSha(made.trim()), tip]);
    } finally {
      await rm(indexFile, { force: true });
    }
  };
};
