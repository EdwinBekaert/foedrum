// The read-only checkouts of the Barkeeper's session (docs/design/humans/barkeeper.md): each
// session has a folder of its own in the work root with a worktree of each target repository at its
// base, and holds that folder's lock while it lives, so the next start removes what a killed one
// left.

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { nodeFiles } from '../checks/text-comparison.ts';
import { firstLineOf, messageOf } from '../platform/errors.ts';
import { type FileLock, takeFileLock } from '../platform/file-lock.ts';
import { removeTree } from '../platform/remove.ts';
import { repoFolder } from './attempt-worktrees.ts';
import { CLONE_FETCH_ARGS, FETCH_TIMEOUT_MS, REMOTE } from './attempt-worktrees-git.ts';
import { aborts, fullSha, gitOutput, inClone } from './clone-git.ts';
import type { Git } from './git.ts';

/** A target repository a session reads. */
export interface CheckoutSource {
  repo: string;
  /** The clone its checkout is added to; undefined where none is named. */
  clone: string | undefined;
  /** The ref of its base in that clone. */
  base: string;
  /** Checked out as the clone has it, with no fetch: the Brewery's own folder. */
  asIs?: boolean;
}

export interface Checkout {
  repo: string;
  path: string;
}

/** One session's folder, its lock held. */
export interface SessionFolder {
  path: string;
  /**
   * Adds a checkout of each source until `signal` aborts. A failed one, and a folder of an earlier
   * session that could not be removed, is told to `failed`.
   */
  addCheckouts(signal: AbortSignal, failed: (line: string) => void): Promise<Checkout[]>;
  /** Removes the checkouts and the folder, and lets the lock go. */
  remove(): Promise<void>;
}

// No link of a repository's own, which could point anywhere on disk: each is checked out as a file
// that holds its target.
const CHECKOUT_CONFIG = { 'core.symlinks': 'false' };

/** The folder of a session's checkouts of pull request heads. */
export const headsOf = (folder: string): string => join(folder, 'heads');

/** Names, in the environment of a session's commands, the folder of the session. */
export const SESSION_FOLDER = 'FOEDRUM_BARKEEPER_SESSION';

/** Whether `folder` is that of a session of `workRoot`, which a checkout may be added to. */
export const isSessionFolder = (workRoot: string, folder: string): boolean =>
  dirname(resolve(folder)) === resolve(workRoot, 'barkeeper') && existsSync(headsOf(folder));

const cloneOf = ({ clone }: Pick<CheckoutSource, 'clone'>): string => {
  if (clone === undefined) throw new Error('.foedrum/local.jsonc names no clone of it');
  return clone;
};

/** Adds to `clone` a detached worktree of `revision` at `path`, its links checked out as files. */
const addDetached = async (
  git: Git,
  clone: string,
  path: string,
  revision: string,
  options: Parameters<typeof gitOutput>[3],
): Promise<void> => {
  const args = ['worktree', 'add', '--force', '--detach', '--', path, revision];
  await gitOutput(inClone(git), clone, args, { ...options, config: CHECKOUT_CONFIG });
};

/**
 * The checkout of `head`, the head of pull request `number` of `source`, in the session's `folder`:
 * made once, detached, with no link or hook of the repository's own.
 */
export const addHeadCheckout = async (
  git: Git,
  folder: string,
  source: Pick<CheckoutSource, 'repo' | 'clone'>,
  number: number,
  head: string,
): Promise<string> => {
  const { repo } = source;
  const clone = cloneOf(source);
  const checkout = join(headsOf(folder), repoFolder(repo), `${number}-${head.slice(0, 12)}`);
  // Written once the checkout is whole: one cut off halfway, this process killed too, is made again.
  const whole = `${checkout}.whole`;
  if (existsSync(whole)) return checkout;
  if (existsSync(checkout)) {
    await removeTree(checkout);
    // Twice by force: git keeps a worktree locked while it adds it.
    await inClone(git)(clone, ['worktree', 'remove', '--force', '--force', checkout]);
  }
  const options = { timeoutMs: FETCH_TIMEOUT_MS };
  // The head by its pull request: someone else's push may be on no branch fetched by default.
  const fetch = [...CLONE_FETCH_ARGS, REMOTE, `refs/pull/${number}/head`];
  await gitOutput(inClone(git), clone, fetch, options);
  await addDetached(git, clone, checkout, fullSha(head), options);
  writeFileSync(whole, '');
  return checkout;
};

const removeFolder = async (
  git: Git,
  folder: string,
  sources: readonly CheckoutSource[],
): Promise<void> => {
  for (const { repo, clone } of sources) {
    const heads = join(headsOf(folder), repoFolder(repo));
    const paths = [
      join(folder, repoFolder(repo)),
      ...nodeFiles.folders(heads).map((name) => join(heads, name)),
    ];
    for (const path of paths) {
      if (clone === undefined || !existsSync(path)) continue;
      // A removal git refuses still loses the folder below, and git prunes its record in time.
      await inClone(git)(clone, ['worktree', 'remove', '--force', path]);
    }
  }
  await removeTree(folder);
};

/**
 * Removes what sessions whose process is gone left in `root`: their locks are free. Gives a line for
 * each folder that stays.
 */
const sweep = async (
  git: Git,
  root: string,
  sources: readonly CheckoutSource[],
): Promise<string[]> => {
  const stayed: string[] = [];
  for (const name of nodeFiles.folders(root)) {
    const lockFile = join(root, `${name}.lock`);
    const lock = takeFileLock(lockFile, 0);
    if (lock === undefined) continue;
    const folder = join(root, name);
    try {
      await removeFolder(git, folder, sources);
    } catch (error) {
      // Another process may hold a file in it, which must not keep a new session from opening.
      stayed.push(
        `cannot remove ${folder}, left by an earlier session: ${firstLineOf(messageOf(error))}`,
      );
    } finally {
      lock.release();
    }
    rmSync(lockFile, { force: true });
  }
  return stayed;
};

/**
 * A new session's folder under `<workRoot>/<kind>`, after the sweep of those left behind. Its
 * checkouts are of `wanted`, some of `sources`, which are every one a folder there may hold.
 */
export const openSessionFolder = async (
  git: Git,
  workRoot: string,
  sources: readonly CheckoutSource[],
  { kind = 'barkeeper', wanted = sources }: { kind?: string; wanted?: typeof sources } = {},
): Promise<SessionFolder> => {
  const root = join(workRoot, kind);
  const stayed = await sweep(git, root, sources);
  mkdirSync(root, { recursive: true });
  const id = randomUUID();
  const path = join(root, id);
  const lockFile = `${path}.lock`;
  // Held before the folder is there, so no other start takes it for one left behind. A new id's
  // lock is nobody else's.
  const lock = takeFileLock(lockFile, 0) as FileLock;
  // With the folder of the heads, which claude may read from its start.
  mkdirSync(headsOf(path), { recursive: true });

  const add = async (source: CheckoutSource, signal: AbortSignal): Promise<Checkout> => {
    const { repo, base } = source;
    const clone = cloneOf(source);
    const checkout = join(path, repoFolder(repo));
    const options = { ...aborts(signal), timeoutMs: FETCH_TIMEOUT_MS };
    if (source.asIs !== true) {
      await gitOutput(inClone(git), clone, [...CLONE_FETCH_ARGS, REMOTE], options);
    }
    await addDetached(git, clone, checkout, base, options);
    return { repo, path: checkout };
  };

  return {
    path,
    async addCheckouts(signal, failed) {
      for (const line of stayed) failed(line);
      const made: Checkout[] = [];
      for (const source of wanted) {
        if (signal.aborted) break;
        try {
          made.push(await add(source, signal));
        } catch (error) {
          failed(`no checkout of ${source.repo}: ${firstLineOf(messageOf(error))}`);
        }
      }
      return made;
    },
    async remove() {
      try {
        await removeFolder(git, path, sources);
      } finally {
        lock.release();
        rmSync(lockFile, { force: true });
      }
    },
  };
};
