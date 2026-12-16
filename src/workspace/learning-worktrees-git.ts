// The worktrees the writeLearnings action and the stocktake's findings file write in
// (docs/design/engine/drivers.md): one worktree per branch, in a clone Foedrum fetches before it
// opens one. Git runs only through the injected `Git`, so unit tests pass a fake one.

import { lstat, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type LearningWorktree, leavesWorktree } from '../engine/learning-pull-requests.ts';
import { errorCode } from '../platform/errors.ts';
import { pathInside, samePath } from '../platform/paths.ts';
import { removeTree } from '../platform/remove.ts';
import { isCommitSha } from '../schemas/store.ts';
import { repoFolder } from './attempt-worktrees.ts';
import { FETCH_ARGS, FETCH_TIMEOUT_MS } from './attempt-worktrees-git.ts';
import { foedrumBranch } from './branch-push-git.ts';
import { aborts, fullSha, gitOutput, inClone, type OwnRemote } from './clone-git.ts';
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

/** The folder of the learning worktrees in a repository's folder: beside the attempts, never in them. */
const LEARNING_FOLDER = 'learning';

/** The clone's remote the fetch reaches, the one git clones from. */
const REMOTE = 'origin';

/** The worktrees of the learning branches of `options.repo`, each branch with its own. */
export const openLearningWorktrees = (options: LearningWorktreesOptions): LearningWorktree => {
  const { workRoot, repo, clone, base } = options;
  const git = inClone(options.git);
  // One fetch and one worktree add at a time in the clone: concurrent ones fail on git's ref locks.
  let working: Promise<unknown> = Promise.resolve();
  const serially = <T>(run: () => Promise<T>): Promise<T> => {
    const done = working.then(run);
    working = done.catch(() => undefined);
    return done;
  };
  const tipOf = async (ref: string, signal?: AbortSignal): Promise<string | undefined> => {
    const args = ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`];
    const found = await git(clone, args, aborts(signal));
    const tip = found.stdout.trim();
    return found.code === 0 && isCommitSha(tip) ? tip : undefined;
  };
  // At the tip the remote holds for the branch, else at the base's, as the fetch just left them.
  const add = async (branch: string, signal?: AbortSignal): Promise<string> => {
    await gitOutput(git, clone, [...FETCH_ARGS, REMOTE], {
      ...aborts(signal),
      timeoutMs: FETCH_TIMEOUT_MS,
    });
    const tip =
      (await tipOf(`refs/remotes/${REMOTE}/${branch}`, signal)) ?? (await tipOf(base, signal));
    if (tip === undefined) throw new Error(`The base ${base} is no commit in ${clone}`);
    // `/` becomes `%`, which no branch holds, so two branches never share a folder. A folder or a
    // registration an earlier run left is replaced: its branch is built again from the tip above.
    const path = join(workRoot, repoFolder(repo), LEARNING_FOLDER, branch.replaceAll('/', '%'));
    await removeTree(path);
    await gitOutput(git, clone, ['worktree', 'add', '--force', '--detach', '--', path, tip], {
      ...aborts(signal),
      timeoutMs: FETCH_TIMEOUT_MS,
    });
    return path;
  };
  // An open kept only while it runs: a call that starts together with it shares it, and a later one
  // builds the branch again, so a commit a refused push left or a tip the remote moved never lingers.
  const opening = new Map<string, Promise<string>>();
  return {
    open: async (branch, signal) => {
      const name = foedrumBranch(branch);
      let path = opening.get(name);
      if (path === undefined) {
        path = serially(() => add(name, signal));
        opening.set(name, path);
        const done = () => opening.delete(name);
        path.then(done, done);
      }
      return path;
    },
    write: async (path, files) => {
      if (files.some((file) => leavesWorktree(file.path))) {
        throw new Error("A file of the change leaves the worktree or reaches git's own files");
      }
      const root = await realpath(path);
      for (const file of files) {
        const target = join(root, ...file.path.split(/[\\/]/));
        // A folder of the repository may be a link: nothing is made or written through one out of the
        // worktree, so the deepest folder there already is is checked before the rest is made.
        let held = dirname(target);
        for (;;) {
          try {
            await lstat(held);
            break;
          } catch (error) {
            if (errorCode(error) !== 'ENOENT') throw error;
            held = dirname(held);
          }
        }
        const folder = await realpath(held);
        if (!samePath(folder, root) && pathInside(root, folder) === undefined) {
          throw new Error(
            'A file of the change leaves the worktree through a link in the repository',
          );
        }
        await mkdir(dirname(target), { recursive: true });
        // Removed first, and then made new, so a link at the file's place is never written through.
        await rm(target, { force: true });
        await writeFile(target, file.text, { flag: 'wx' });
      }
    },
    commit: async (path, message, signal) => {
      const run = (args: string[]) => gitOutput(git, path, args, aborts(signal));
      await run(['add', '-A', '--', '.']);
      if ((await run(['status', '--porcelain', '-z'])).length > 0) {
        await run(['commit', '--no-verify', '-q', '-m', message]);
      }
      return fullSha(
        (await run(['rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}'])).trim(),
      );
    },
  };
};
