// Git in a clone that attempt worktrees share (docs/design/engine/git-use.md): the engine's calls
// there run with no hook or fsmonitor, and the push's base fetch runs in a git directory of
// Foedrum's own, with the clone's objects and the URL Foedrum names.

import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { devNull } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../platform/remove.ts';
import { isCommitSha, noCommitSha } from '../schemas/store.ts';
import { type Git, type GitOptions, type GitResult, gitFailure } from './git.ts';

/**
 * The repository's remote as Foedrum names it, which the base fetch reaches from git directories
 * of Foedrum's own, never through the clone's configuration.
 */
export interface OwnRemote {
  /** `https://github.com/<owner>/<name>.git`: the repository the pull request goes into. */
  url: string;
  /** The folder each call makes its git directory in, and removes it from after. */
  root: string;
  /** The name of each git directory; default a random UUID. */
  id?: () => string;
}

/**
 * What every engine call in the clone runs with: no hook of the clone's, such as
 * reference-transaction on a ref update, which could fail the engine's own call; no fsmonitor,
 * whose daemon would outlive it.
 */
const IN_CLONE = { 'core.hooksPath': devNull, 'core.fsmonitor': 'false' };

/** Who makes a commit of Foedrum's: Foedrum, so the user's configuration need not name one. */
export const FOEDRUM_IDENTITY = {
  GIT_AUTHOR_NAME: 'Foedrum',
  GIT_AUTHOR_EMAIL: 'foedrum@localhost',
  GIT_COMMITTER_NAME: 'Foedrum',
  GIT_COMMITTER_EMAIL: 'foedrum@localhost',
};

/** git in the clone, with no hook or fsmonitor of the clone's. */
export const inClone =
  (git: Git): Git =>
  (cwd, args, options = {}) =>
    git(cwd, args, { ...options, config: { ...options.config, ...IN_CLONE } });

/**
 * git's answer in the clone `cwd` whether a commit is on the line to `of`: exit 0 says
 * it is, 1 that it is not, and any other end is git failing, also when it is killed after
 * `timeoutMs`, which defaults to git's own: its result then, for a caller that words the failure.
 */
export const ancestryIn =
  (git: Git, cwd: string, signal?: AbortSignal, timeoutMs?: number) =>
  async (commit: string, of: string): Promise<boolean | GitResult> => {
    const args = ['merge-base', '--is-ancestor', commit, of];
    const options = { ...aborts(signal), ...(timeoutMs === undefined ? {} : { timeoutMs }) };
    const result = await inClone(git)(cwd, args, options);
    return result.code === 0 || result.code === 1 ? result.code === 0 : result;
  };

/** `ancestryIn`, which throws when git fails. */
export const isAncestorIn = (git: Git, cwd: string, signal?: AbortSignal, timeoutMs?: number) => {
  const ask = ancestryIn(git, cwd, signal, timeoutMs);
  return async (commit: string, of: string): Promise<boolean> => {
    const answer = await ask(commit, of);
    if (typeof answer === 'boolean') return answer;
    throw new Error(`git merge-base failed: ${gitFailure(answer)}`);
  };
};

/** No hook, gc or maintenance in Foedrum's own git directory: a gc would prune the clone's objects. */
const OWN_CONFIG = { 'core.hooksPath': devNull, 'gc.auto': '0', 'maintenance.auto': 'false' };

/**
 * The URL Foedrum names as the promisor remote of its own git directory, for a partial clone: a
 * delta of a file the clone has no copy of then resolves from that URL, never through the clone's
 * configuration.
 */
const PROMISOR = 'foedrum';
const FILTER = 'blob:none';

/** The signal as git's options take it. */
export const aborts = (signal: AbortSignal | undefined): GitOptions =>
  signal === undefined ? {} : { signal };

/** `sha` when it is a full commit sha; otherwise it throws the line that says why not. */
export const fullSha = (sha: string): string => {
  if (!isCommitSha(sha)) throw new Error(noCommitSha(sha));
  return sha;
};

/** The output of a git call that must succeed; git's first line of why, when it fails. */
export const gitOutput = async (
  git: Git,
  cwd: string,
  args: readonly string[],
  options?: GitOptions,
): Promise<string> => {
  const result = await git(cwd, args, options);
  if (result.code !== 0) {
    // The git command, after git's own options such as `--git-dir`.
    const command = args.find((arg) => !arg.startsWith('-')) ?? 'git';
    throw new Error(`git ${command} failed: ${gitFailure(result)}`);
  }
  return result.stdout;
};

/** A git directory of Foedrum's own whose objects are the clone's. */
export interface OwnGitDir {
  /** The URL Foedrum names. */
  url: string;
  /** The directory itself. */
  path: string;
  /** The clone's object store, which git there writes into. */
  objects: string;
  /** git in the directory; its output, or throws with git's reason. */
  run(args: readonly string[], options?: GitOptions): Promise<string>;
  /**
   * Fetches `refspec` from the URL Foedrum names, with nothing else: no tags, no FETCH_HEAD, no
   * submodules, no maintenance. Into a partial clone it fetches blobless, with that URL as the
   * directory's promisor remote.
   */
  fetch(refspec: string, timeoutMs: number): Promise<void>;
  /**
   * git in the directory, its result whatever its exit code: in a partial clone, an object the
   * clone lacks comes from the URL Foedrum names, as the fetch's do.
   */
  read(args: readonly string[], options?: GitOptions): Promise<GitResult>;
}

/** `promise`, or the reason of `signal` as soon as it aborts first. */
const until = <T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> => {
  if (signal === undefined) return promise;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
};

/**
 * `ask`'s answer, kept for the opener it is made for: one ask serves every call, also calls that
 * start together. A failed ask is not kept, so the next call asks again. Only what cannot change
 * while the clone is in use is kept this way: its common git directory, and that serveShell made
 * its managed clone (docs/design/engine/git-use.md).
 * The ask runs under the signal of the call that starts it; a call that joins it stops waiting on
 * its own signal, and asks again under it when the starter's abort ended the ask.
 */
export const asked = <T>(ask: (signal?: AbortSignal) => Promise<T>) => {
  interface Ask {
    promise: Promise<T>;
    signal: AbortSignal | undefined;
  }
  let current: Ask | undefined;
  const start = (signal: AbortSignal | undefined): Ask => {
    const started: Ask = {
      signal,
      promise: ask(signal).catch((error: unknown) => {
        if (current === started) current = undefined;
        throw error;
      }),
    };
    return started;
  };
  return async (signal?: AbortSignal): Promise<T> => {
    for (;;) {
      signal?.throwIfAborted();
      current ??= start(signal);
      const started = current;
      try {
        return await until(started.promise, signal);
      } catch (error) {
        const handedOver =
          started.signal !== signal && started.signal?.aborted === true && signal?.aborted !== true;
        if (!handedOver) throw error;
      }
    }
  };
};

const noGitDir = (clone: string) =>
  new Error(`git rev-parse did not name the git directory of ${clone}`);

/** The clone's common git directory, asked once for the opener that holds it. */
export const commonDirOf = (git: Git, clone: string) =>
  asked(async (signal) => {
    const args = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
    const common = (await gitOutput(inClone(git), clone, args, aborts(signal))).trim();
    if (common === '') throw noGitDir(clone);
    return common;
  });

/** The clone's common git directory and object format, asked once for the opener that holds it. */
export const ownNamesOf = (git: Git, clone: string) =>
  asked(async (signal) => {
    const named = await gitOutput(
      inClone(git),
      clone,
      ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-object-format'],
      aborts(signal),
    );
    const [common, format] = named.split(/\r?\n/);
    if (common === undefined || format === undefined || common === '' || format === '') {
      throw noGitDir(clone);
    }
    return { common, format };
  });

/**
 * Runs `use` with a git directory of its own, made for it in the remote's root and removed after,
 * also when it fails: git there reads that directory's configuration and hooks, never
 * the clone's, and writes into the clone's object store (`<git-common-dir>/objects`, so the
 * clone's alternates still count). Nothing a call killed at its deadline left is read again.
 * `names` is the clone's `ownNamesOf`, made once for the opener.
 */
export const withOwnGitDir = async <T>(
  git: Git,
  clone: string,
  own: OwnRemote,
  names: ReturnType<typeof ownNamesOf>,
  signal: AbortSignal | undefined,
  use: (dir: OwnGitDir) => Promise<T>,
): Promise<T> => {
  const signalled = aborts(signal);
  const { common, format } = await names(signal);
  const { url, root, id = randomUUID } = own;
  const gitDir = join(root, `${id()}.git`);
  const prefix = [`--git-dir=${gitDir}`];
  // git's options in the directory: the clone's objects, and its own configuration over the call's.
  const inDir = (options: GitOptions): GitOptions => ({
    ...signalled,
    ...options,
    env: { ...options.env, GIT_OBJECT_DIRECTORY: join(common, 'objects') },
    config: { ...options.config, ...OWN_CONFIG },
  });
  const run = (args: readonly string[], options: GitOptions = {}): Promise<string> =>
    gitOutput(git, root, [...prefix, ...args], inDir(options));
  // Whether the clone is partial, asked once per directory, which is then set up as one.
  let partialSetUp: Promise<boolean> | undefined;
  const partialClone = (): Promise<boolean> => {
    partialSetUp ??= (async () => {
      // A partial clone as the clone's configuration says: a promisor remote, or the extension
      // older gits write. One that says so falsely fetches no files, and one that hides it fails
      // to fetch.
      const promisor = await inClone(git)(
        clone,
        ['config', '--get-regexp', String.raw`^(extensions\.partialclone|remote\..*\.promisor)$`],
        signalled,
      );
      const partial =
        promisor.code === 0 &&
        promisor.stdout
          .split(/\r?\n/)
          .some(
            (line) =>
              /^extensions\.partialclone \S/i.test(line) || / (?:true|yes|on|1)$/i.test(line),
          );
      if (partial) {
        await run(['config', 'core.repositoryformatversion', '1']);
        await run(['config', 'extensions.partialClone', PROMISOR]);
      }
      return partial;
    })();
    return partialSetUp;
  };
  // The promisor remote of a partial clone's directory, for the call only.
  const promisorConfig = (partial: boolean): Record<string, string> =>
    partial
      ? {
          [`remote.${PROMISOR}.url`]: url,
          [`remote.${PROMISOR}.promisor`]: 'true',
          [`remote.${PROMISOR}.partialclonefilter`]: FILTER,
        }
      : {};
  const read = async (args: readonly string[], options: GitOptions = {}): Promise<GitResult> => {
    const partial = await partialClone();
    const config = { ...options.config, ...promisorConfig(partial) };
    return git(root, [...prefix, ...args], inDir({ ...options, config }));
  };
  const fetch = async (refspec: string, timeoutMs: number): Promise<void> => {
    const partial = await partialClone();
    await run(
      [
        'fetch',
        '--quiet',
        '--no-tags',
        '--no-write-fetch-head',
        '--no-recurse-submodules',
        // A gc there would prune every object of the clone that its own refs do not reach.
        '--no-auto-maintenance',
        ...(partial ? [`--filter=${FILTER}`] : []),
        '--end-of-options',
        partial ? PROMISOR : url,
        refspec,
      ],
      { timeoutMs, config: promisorConfig(partial) },
    );
  };
  try {
    // git init makes the directory, but not the folder it is in.
    await mkdir(root, { recursive: true });
    await gitOutput(
      git,
      root,
      [...prefix, 'init', '--bare', '--quiet', '--template=', `--object-format=${format}`],
      signalled,
    );
    return await use({ url, path: gitDir, objects: join(common, 'objects'), run, fetch, read });
  } finally {
    await removeTree(gitDir);
  }
};
