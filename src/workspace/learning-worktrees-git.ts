// The worktrees the writeLearnings action and the stocktake's findings file write in
// (docs/design/engine/drivers.md): one worktree per branch, in a clone Foedrum fetches before it
// opens one. Git runs only through the injected `Git`, so unit tests pass a fake one.

import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type LearningWorktree, leavesWorktree, shown } from '../engine/learning-pull-requests.ts';
import { errorCode } from '../platform/errors.ts';
import { removeTree } from '../platform/remove.ts';
import { repoFolder } from './attempt-worktrees.ts';
import { CLONE_FETCH_ARGS, FETCH_TIMEOUT_MS, REMOTE } from './attempt-worktrees-git.ts';
import { foedrumBranch } from './branch-push-git.ts';
import { aborts, fullSha, gitOutput, inClone, type OwnRemote } from './clone-git.ts';
import { type Git, gitFailure } from './git.ts';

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

// What is not there is no failure; any other one, such as a file where a folder should be, is the
// system's own error.
const missing = (error: unknown): undefined => {
  if (errorCode(error) === 'ENOENT') return undefined;
  throw error;
};

// Whether a folder on the way to a file is a link, which a write would follow out of the worktree.
// A folder that is not there yet is no link.
const throughLink = async (root: string, parts: readonly string[]): Promise<boolean> => {
  let at = root;
  for (const part of parts.slice(0, -1)) {
    at = join(at, part);
    const found = await lstat(at).catch(missing);
    if (found === undefined) return false;
    if (found.isSymbolicLink()) return true;
  }
  return false;
};

const partsOf = (file: string): string[] => file.split(/[\\/]/);

/** Throws unless `file` is inside the worktree at `path`, by no link, so it may be `done`. */
const checked = async (path: string, file: string, done: 'read' | 'written'): Promise<void> => {
  if (leavesWorktree(file)) {
    throw new Error(`The file "${shown(file)}" leaves the worktree or reaches git's own files`);
  }
  if (await throughLink(path, partsOf(file))) {
    throw new Error(`The file "${shown(file)}" would be ${done} through a link`);
  }
};

/** The worktrees of the learning branches of `options.repo`, each branch with its own. */
export const openLearningWorktrees = (options: LearningWorktreesOptions): LearningWorktree => {
  const { workRoot, repo, clone, base } = options;
  const git = inClone(options.git);
  // Outside the attempts folder, whose cleanup removes every worktree no attempt claims. A branch
  // name's segments hold no `%`, so two branches never share a folder.
  const pathOf = (branch: string): string =>
    join(workRoot, repoFolder(repo), 'learning', branch.replaceAll('/', '%'));

  // One fetch at a time: concurrent fetches in one clone fail on git's ref locks.
  let fetching: Promise<unknown> = Promise.resolve();
  const fetchSerially = (signal: AbortSignal | undefined): Promise<string> => {
    const fetched = fetching.then(() =>
      gitOutput(git, clone, [...CLONE_FETCH_ARGS, REMOTE], {
        ...aborts(signal),
        timeoutMs: FETCH_TIMEOUT_MS,
      }),
    );
    fetching = fetched.catch(() => undefined);
    return fetched;
  };
  const commitOf = async (
    revision: string,
    signal: AbortSignal | undefined,
  ): Promise<string | undefined> => {
    const args = ['rev-parse', '--verify', '--quiet', '--end-of-options', `${revision}^{commit}`];
    const resolved = await git(clone, args, aborts(signal));
    return resolved.code === 0 ? resolved.stdout.trim() : undefined;
  };

  // Every open builds the worktree again, so nothing a refused push or a run before left stays.
  const build = async (branch: string, signal: AbortSignal | undefined): Promise<string> => {
    await fetchSerially(signal);
    const tip = await commitOf(`refs/remotes/${REMOTE}/${branch}`, signal);
    const start = tip ?? (await commitOf(base, signal));
    if (start === undefined) throw new Error(`The base ${base} is no commit in ${clone}`);
    const path = pathOf(branch);
    await removeTree(path);
    await mkdir(dirname(path), { recursive: true });
    // `--force` adds it where git still has the record of the folder just removed.
    const args = ['worktree', 'add', '--force', '--detach', '--', path, start];
    await gitOutput(git, clone, args, { ...aborts(signal), timeoutMs: FETCH_TIMEOUT_MS });
    return path;
  };

  const opening = new Map<string, Promise<string>>();
  return {
    async open(branch, signal) {
      foedrumBranch(branch);
      let running = opening.get(branch);
      if (running === undefined) {
        running = build(branch, signal).finally(() => opening.delete(branch));
        opening.set(branch, running);
      }
      return running;
    },
    async write(path, files) {
      // Every file is checked before any is written.
      for (const { path: file } of files) await checked(path, file, 'written');
      for (const { path: file, text } of files) {
        const target = join(path, ...partsOf(file));
        await mkdir(dirname(target), { recursive: true });
        // A file that is a link is replaced, never written through.
        await rm(target, { force: true });
        await writeFile(target, text);
      }
    },
    async read(path, file) {
      await checked(path, file, 'read');
      const target = join(path, ...partsOf(file));
      const found = await lstat(target).catch(missing);
      if (found === undefined) return undefined;
      // A file that is a link would be read out of the worktree.
      if (found.isSymbolicLink()) {
        throw new Error(`The file "${shown(file)}" would be read through a link`);
      }
      return readFile(target, 'utf8');
    },
    async commit(path, message, signal) {
      await gitOutput(git, path, ['add', '--all'], aborts(signal));
      const staged = await git(path, ['diff', '--cached', '--quiet'], aborts(signal));
      if (staged.code !== 0 && staged.code !== 1) {
        throw new Error(`git diff failed: ${gitFailure(staged)}`);
      }
      // No hook runs: `--no-verify` and the clone's hooks path set to nothing.
      if (staged.code === 1) {
        await gitOutput(git, path, ['commit', '--no-verify', '-q', '-m', message], aborts(signal));
      }
      const head = await gitOutput(
        git,
        path,
        ['rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}'],
        aborts(signal),
      );
      return fullSha(head.trim());
    },
  };
};
