// The merge-tree of an open pull request's head and its base's tip
// (docs/design/intake/open-pull-requests.md), the shell: git in a git directory of Foedrum's own
// with the clone's objects, so no hook and no configuration of the clone's takes part, and no merge
// driver a `.gitattributes` names runs. The checks on the merged tree, and Brett's scratch trees,
// get a worktree from such a directory. Git runs only through the injected `Git`, so unit tests
// pass a fake one.

import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { MergeTreeResult } from '../engine/base-check.ts';
import { borrowedStores } from '../platform/check-sandbox.ts';
import { errorCode } from '../platform/errors.ts';
import { pathInside } from '../platform/paths.ts';
import { realPath } from '../platform/real-path.ts';
import { removeTree } from '../platform/remove.ts';
import { isCommitSha } from '../schemas/store.ts';
import { isAttemptBranch } from './attempt-commits-git.ts';
import {
  aborts,
  FOEDRUM_IDENTITY,
  fullSha,
  gitOutput,
  inClone,
  type OwnGitDir,
  type OwnRemote,
  ownNamesOf,
  withOwnGitDir,
} from './clone-git.ts';
import { type Git, type GitResult, gitFailure } from './git.ts';

export interface MergeTreeOptions {
  git: Git;
  /** The clone the attempt worktrees are added to: the user's, or the managed one. */
  clone: string;
  /** The remote as Foedrum names it: a blobless clone's missing blobs come from there. */
  own?: OwnRemote;
}

/** A merge of a large tree takes a while; the intake pass's deadline aborts it sooner. */
const MERGE_TIMEOUT_MS = 120_000;

/** The checkout of the merged tree, which in a blobless clone fetches its blobs. */
const CHECKOUT_TIMEOUT_MS = 300_000;

/** A ref of the clone's that the merged tree's directory gets: a tag or a remote-tracking ref. */
const COPIED_REF = /^refs\/(?:tags|remotes)\/\S+$/;
/** Whether a line of `for-each-ref` names a full commit sha and such a ref. */
const isCopiedRef = (line: string): boolean => {
  const [sha = '', ref = '', ...rest] = line.split(' ');
  return isCommitSha(sha) && COPIED_REF.test(ref) && rest.length === 0;
};

const mergeArgs = (head: string, tip: string): string[] => [
  'merge-tree',
  '--write-tree',
  '--name-only',
  '--no-messages',
  '-z',
  '--end-of-options',
  fullSha(head),
  fullSha(tip),
];

/** What git's merge-tree answered: the merged tree, and the files of a conflict. */
const mergeOf = (result: GitResult): { tree: string; conflicts: string[] } => {
  // 0: clean, 1: conflicts; anything else is git failing.
  if (result.code !== 0 && result.code !== 1) {
    throw new Error(`git merge-tree failed: ${gitFailure(result)}`);
  }
  // The merged tree, then each conflicting file, each after a NUL.
  const [tree = '', ...named] = result.stdout.split('\0');
  if (result.code === 0) return { tree: tree.trim(), conflicts: [] };
  const conflicts = [...new Set(named.filter((file) => file !== ''))];
  if (conflicts.length === 0) {
    throw new Error(`git merge-tree named no conflicting file: ${gitFailure(result)}`);
  }
  return { tree: tree.trim(), conflicts };
};

/**
 * Fetches the head of pull request `number` into the clone's objects: it may be in no branch of
 * the remote's, as a fork's, or one pushed by hand. The ref at `tip` makes the fetch bring only
 * what the clone lacks.
 */
const fetchHead = async (dir: OwnGitDir, number: number, tip: string): Promise<void> => {
  await dir.run(['update-ref', 'refs/heads/base', fullSha(tip)]);
  await dir.fetch(`+refs/pull/${number}/head:refs/heads/pull`, CHECKOUT_TIMEOUT_MS);
};

/**
 * How `head` and `tip`, both full shas, merge: the clone has them, else `head` is that of the pull
 * request `pullRequest`, which is fetched first.
 */
export const openMergeTree = ({ git, clone, own }: MergeTreeOptions) => {
  const names = ownNamesOf(git, clone);
  return async (
    head: string,
    tip: string,
    signal?: AbortSignal,
    pullRequest?: number,
  ): Promise<MergeTreeResult> => {
    const args = mergeArgs(head, tip);
    if (own === undefined) {
      throw new Error(`The merge-tree in ${clone} names no URL to reach the remote by`);
    }
    const result = await withOwnGitDir(git, clone, own, names, signal, async (dir) => {
      if (pullRequest !== undefined) await fetchHead(dir, pullRequest, tip);
      return dir.read(args, { timeoutMs: MERGE_TIMEOUT_MS });
    });
    const { conflicts } = mergeOf(result);
    return conflicts.length === 0 ? { kind: 'clean' } : { kind: 'conflicts', files: conflicts };
  };
};

/** A worktree of the merged tree of `head` and `tip` for `use`, removed after. */
export type MergedTree = <T>(
  head: string,
  tip: string,
  use: (worktree: string) => Promise<T>,
  signal?: AbortSignal,
) => Promise<T>;

/**
 * Runs `use` with a worktree of the merged tree of `head` and `tip`: a commit of it on
 * both, checked out from a git directory of Foedrum's own that borrows the clone's objects and
 * holds a copy of its tags and remote-tracking refs. Both go when `use` ends, also when it fails.
 */
export const openMergedTree = ({ git, clone, own }: MergeTreeOptions): MergedTree => {
  const names = ownNamesOf(git, clone);
  return async <T>(
    head: string,
    tip: string,
    use: (worktree: string) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> => {
    const args = mergeArgs(head, tip);
    if (own === undefined) {
      throw new Error(`The merged tree in ${clone} names no URL to reach the remote by`);
    }
    return withOwnGitDir(git, clone, own, names, signal, async (dir) => {
      const { tree, conflicts } = mergeOf(await dir.read(args, { timeoutMs: MERGE_TIMEOUT_MS }));
      if (conflicts.length > 0) {
        throw new Error(`the merge with ${tip} conflicts in ${conflicts.join(', ')}`);
      }
      const message = 'The merged tree the checks read';
      const commit = fullSha(
        (
          await dir.run(['commit-tree', fullSha(tree), '-p', head, '-p', tip, '-m', message], {
            env: FOEDRUM_IDENTITY,
          })
        ).trim(),
      );
      return checkedOut({ git, clone }, dir, commit, use, signal);
    });
  };
};

/**
 * Runs `use` with a worktree of `commit` checked out from `dir`, a git directory of Foedrum's own,
 * which gets a copy of the clone's tags and remote-tracking refs and borrows its objects. The
 * worktree goes when `use` ends, also when it fails.
 */
const checkedOut = async <T>(
  { git, clone }: Pick<MergeTreeOptions, 'git' | 'clone'>,
  dir: OwnGitDir,
  commit: string,
  use: (worktree: string) => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> => {
  // The clone's tags and remote-tracking refs, so `git describe` or a log of the base reads
  // what it reads in a check step's worktree.
  const listed = await gitOutput(
    inClone(git),
    clone,
    ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/tags', 'refs/remotes'],
    signal === undefined ? {} : { signal },
  );
  const refs = listed
    .split(/\r?\n/)
    .filter(isCopiedRef)
    .map((line) => `${line}\n`);
  await writeFile(join(dir.path, 'packed-refs'), refs.join(''));
  // git in the worktree runs without the call's object directory: it borrows the clone's.
  await mkdir(join(dir.path, 'objects', 'info'), { recursive: true });
  await writeFile(join(dir.path, 'objects', 'info', 'alternates'), `${dir.objects}\n`);
  const worktree = dir.path.replace(/\.git$/, '.tree');
  try {
    await addWorktree(dir, worktree, commit);
    return await use(worktree);
  } finally {
    await removeTree(worktree);
  }
};

/** A detached worktree of `commit` at `path`, checked out from `dir`. */
const addWorktree = async (dir: OwnGitDir, path: string, commit: string): Promise<void> => {
  const added = await dir.read(
    ['worktree', 'add', '--quiet', '--detach', '--end-of-options', path, commit],
    { timeoutMs: CHECKOUT_TIMEOUT_MS },
  );
  if (added.code !== 0) throw new Error(`git worktree add failed: ${gitFailure(added)}`);
};

/**
 * Runs `use` with a scratch worktree of the tip of `branch`, an attempt's branch in the clone, and
 * commits the files it names on that branch, as Foedrum, with `message`; the commit's
 * sha, or none when `use` names no file.
 */
export type BranchCommit = <T>(
  branch: string,
  message: string,
  use: (worktree: string) => Promise<{ value: T; files: readonly string[] }>,
  signal?: AbortSignal,
) => Promise<{ value: T; commit?: string }>;

export const openBranchCommit = ({ git, clone, own }: MergeTreeOptions): BranchCommit => {
  const names = ownNamesOf(git, clone);
  return async <T>(
    branch: string,
    message: string,
    use: (worktree: string) => Promise<{ value: T; files: readonly string[] }>,
    signal?: AbortSignal,
  ): Promise<{ value: T; commit?: string }> => {
    if (!isAttemptBranch(branch)) throw new Error(`${JSON.stringify(branch)} is no attempt branch`);
    if (own === undefined) {
      throw new Error(`The scratch tree in ${clone} names no URL to reach the remote by`);
    }
    const ref = `refs/heads/${branch}`;
    const inTheClone = inClone(git);
    const tip = fullSha(
      (
        await gitOutput(
          inTheClone,
          clone,
          ['rev-parse', '--verify', `${ref}^{commit}`],
          aborts(signal),
        )
      ).trim(),
    );
    return withOwnGitDir(git, clone, own, names, signal, (dir) =>
      checkedOut(
        { git, clone },
        dir,
        tip,
        async (worktree) => {
          const { value, files } = await use(worktree);
          if (files.length === 0) return { value };
          // The tip's tree with the files as the tree holds them, in an index of the directory's own.
          const index = { env: { GIT_INDEX_FILE: join(dir.path, 'foedrum.index') } };
          await dir.run(['read-tree', tip], index);
          let changed = 0;
          for (const file of files) {
            // Only a regular file of the tip's tree, with its mode: a link that a checkout without
            // symlinks wrote as a file stays a link.
            const entry = await dir.run(['ls-files', '-s', '--', file], index);
            const mode = /^(100644|100755) /.exec(entry)?.[1];
            if (mode === undefined) continue;
            // As a commit of that path stores it, through the tree's attributes and core.autocrlf:
            // a checkout's CRLF goes back to the repository's line ends.
            const blob = (await hashInTree(git, dir, worktree, file, signal)).trim();
            await dir.run(
              ['update-index', '--add', '--cacheinfo', `${mode},${blob},${file}`],
              index,
            );
            changed += 1;
          }
          if (changed === 0) return { value };
          const tree = (await dir.run(['write-tree'], index)).trim();
          const made = await dir.run(['commit-tree', tree, '-p', tip, '-m', message], {
            env: FOEDRUM_IDENTITY,
          });
          const commit = fullSha(made.trim());
          // Only from the tip the tree was made from: a branch moved meanwhile is no one's to lose.
          await gitOutput(inTheClone, clone, ['update-ref', ref, commit, tip], aborts(signal));
          return { value, commit };
        },
        signal,
      ),
    );
  };
};

/**
 * Writes `file` of the scratch tree `worktree` into the clone's objects as a commit of it would:
 * git runs inside the tree, so the tree's `.gitattributes` take part, with the tree's
 * git directory named by Foedrum, never read from the tree's `.git` file.
 */
const hashInTree = (
  git: Git,
  dir: OwnGitDir,
  worktree: string,
  file: string,
  signal: AbortSignal | undefined,
): Promise<string> =>
  gitOutput(
    git,
    worktree,
    [
      `--git-dir=${join(dir.path, 'worktrees', basename(worktree))}`,
      `--work-tree=${worktree}`,
      'hash-object',
      '-w',
      `--path=${file}`,
      '--',
      file,
    ],
    { ...aborts(signal), env: { GIT_OBJECT_DIRECTORY: dir.objects } },
  );

/** A pull request's head to check out beside the tip of the branch it merges into. */
export interface PullRequestAt {
  number: number;
  /** The full sha checked out, though the pull request may head another by now. */
  head: string;
  /** The full sha of that tip, which the clone has. */
  tip: string;
  /** The folder of the worktree that gets the tip's files. */
  baseFolder: string;
  /** A commit of the head's history whose changes since are wanted, not the whole change's. */
  from?: string | undefined;
}

/** `from` is in the history of the head no more: the branch was rewritten. */
export class CommitGone extends Error {}

/** `from` when `head` has it in its history. */
const inHistory = async (dir: OwnGitDir, from: string, head: string): Promise<string> => {
  // A commit the clone does not hold is in no history of the head just fetched: `cat-file -e` ends
  // 1 for it, where `merge-base` would end 128 as for any failure.
  const held = await dir.read(['cat-file', '-e', fullSha(from)]);
  const found =
    held.code === 1
      ? held
      : await dir.read(['merge-base', '--is-ancestor', fullSha(from), fullSha(head)]);
  if (found.code === 1) {
    throw new CommitGone(
      `the commit ${from.slice(0, 9)} read last is no longer in the branch's history`,
    );
  }
  if (found.code !== 0) throw new Error(`git merge-base failed: ${gitFailure(found)}`);
  return from;
};

/**
 * Runs `use` with a worktree of `head`, and in `baseFolder` of it one of `tip`, both checked out
 * from a git directory of Foedrum's own where `base` is the tip: `git diff base...HEAD` there is the
 * pull request's change. `changed` is the files of that change, or with `from` those changed since
 * it, and `reads` the folders git in the worktree reads beside it. All of it goes when `use` ends, also when it fails.
 */
export const openPullRequestTree = ({ git, clone, own }: MergeTreeOptions & { own: OwnRemote }) => {
  const names = ownNamesOf(git, clone);
  return async <T>(
    { number, head, tip, baseFolder, from }: PullRequestAt,
    use: (worktree: string, found: { changed: string[]; reads: string[] }) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> =>
    withOwnGitDir(git, clone, own, names, signal, async (dir) => {
      await fetchHead(dir, number, tip);
      const since =
        from === undefined
          ? fullSha((await dir.run(['merge-base', tip, fullSha(head)])).trim())
          : await inHistory(dir, from, head);
      const listed = await dir.run([
        'diff',
        '--name-only',
        '-z',
        '--no-renames',
        '--no-ext-diff',
        '--end-of-options',
        since,
        head,
      ]);
      const found = {
        changed: listed.split('\0').filter((name) => name !== ''),
        reads: [dir.path, dir.objects, ...borrowedStores(dirname(dir.objects))],
      };
      return checkedOut(
        { git, clone },
        dir,
        head,
        async (worktree) => {
          const base = join(worktree, baseFolder);
          // A link the head holds there could lead the checkout out of the tree.
          const taken = await lstat(base).catch((error: unknown) => {
            if (errorCode(error) === 'ENOENT') return undefined;
            throw error;
          });
          if (taken !== undefined) {
            throw new Error(`The pull request holds ${baseFolder}, where the base goes`);
          }
          await addWorktree(dir, base, tip);
          return use(worktree, found);
        },
        signal,
      );
    });
};

/** A file of a scratch tree rewritten after its checkout: a mutant's. */
export interface TreeEdit {
  /** A plain relative path, with forward slashes. */
  file: string;
  /** The file's new text from its text as git checked it out; throws when it cannot be made. */
  rewrite: (checkedOut: string) => string;
}

/** A worktree of `commit`, with `edit` written over its file, for `use`, removed after. */
export type CommitTree = <T>(
  commit: string,
  use: (worktree: string) => Promise<T>,
  options?: { signal?: AbortSignal; edit?: TreeEdit },
) => Promise<T>;

/**
 * Runs `use` with a scratch worktree of `commit`, checked out from a git directory of Foedrum's
 * own as the merged tree is. Both go when `use` ends, also when it fails.
 */
export const openCommitTree = ({ git, clone, own }: MergeTreeOptions): CommitTree => {
  const names = ownNamesOf(git, clone);
  return async <T>(
    commit: string,
    use: (worktree: string) => Promise<T>,
    options: { signal?: AbortSignal; edit?: TreeEdit } = {},
  ): Promise<T> => {
    const { signal, edit } = options;
    const sha = fullSha(commit);
    if (own === undefined) {
      throw new Error(`The scratch tree in ${clone} names no URL to reach the remote by`);
    }
    return withOwnGitDir(git, clone, own, names, signal, (dir) =>
      checkedOut(
        { git, clone },
        dir,
        sha,
        async (worktree) => {
          if (edit !== undefined) {
            // A plain relative path the mutant check accepted. A link the commit holds, there or on
            // the way, could lead the write out of the tree: only a regular file inside it is edited.
            const file = join(worktree, ...edit.file.split('/'));
            const found = await lstat(file).catch(() => undefined);
            if (
              found?.isFile() !== true ||
              pathInside(realPath(worktree), realPath(file)) === undefined
            ) {
              throw new Error(
                `${JSON.stringify(edit.file)} is no regular file of the scratch tree`,
              );
            }
            // Read strictly: a lossy decode would rewrite every byte that is not UTF-8.
            let text: string;
            try {
              text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(file));
            } catch {
              throw new Error(
                `${JSON.stringify(edit.file)} is not UTF-8: a rewrite would change more than its line`,
              );
            }
            await writeFile(file, edit.rewrite(text));
          }
          return use(worktree);
        },
        signal,
      ),
    );
  };
};
