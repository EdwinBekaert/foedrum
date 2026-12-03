// The state branch's shell (ADR 0011, ADR 0024): gathers facts from git and the store, and
// carries out what state-branch.ts decides. Git runs only through the injected `Git`.

import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { errorCode } from '../platform/errors.ts';
import { type FileLock, takeFileLock } from '../platform/file-lock.ts';
import { removeStaleLock } from '../platform/index-lock.ts';
import { removeTree } from '../platform/remove.ts';
import { type Rename, replaceFile } from '../platform/replace-file.ts';
import { PathSafeId } from '../schemas/ids.ts';
import { type Git, type GitOptions, gitFailure } from '../workspace/git.ts';
import type { EventStore } from './event-store.ts';
import type { ArchiveShelf } from './rack.ts';
import {
  archivePath,
  classifyPush,
  commitMessage,
  decideStart,
  isArchiveDate,
  isLogPath,
  logPathOf,
  mergeLogs,
  planCatchUp,
  planFlush,
  remoteCommitOf,
  type StartDecision,
  StateBranchStopError,
  secretRefusal,
  unsafeEntries,
} from './state-branch.ts';

export interface StateBranchOptions {
  store: EventStore;
  git: Git;
  /** The Brewery clone. */
  clone: string;
  /** The state branch's own worktree, in the work root outside the clone (ADR 0012). */
  worktree: string;
  /** Default `origin`. */
  remote?: string;
  /** Default `foedrum/state`. */
  branch?: string;
  /** Where a stale lock file's removal is said; default nowhere. */
  out?: (line: string) => void;
  /** Waits between tries for the writer lock at a start, and for a refused move; default a timer. */
  sleep?: (ms: number) => Promise<void>;
  /** How long a start waits for another writer's lock before it stops, in ms; default `WRITER_WAIT_MS`. */
  writerWaitMs?: number;
  /** Moves a batch's folder into the archive; default node's rename. */
  rename?: Rename;
  /**
   * Whether a local target repository's attempt worktrees use the clone too: their fetches and
   * branch deletes take its packed-refs.lock outside the writer lock, so it is never removed
   * (ADR 0351). Default false.
   */
  sharedWithTarget?: boolean;
}

export type FlushResult =
  | { kind: 'pushed'; through: number; commit: string }
  /** Nothing to push. */
  | { kind: 'unchanged' }
  /** Not pushed (no network, a remote hook); the marker stays and the next boundary retries. */
  | { kind: 'failed'; reason: string };

export interface StartResult {
  decision: StartDecision['kind'];
  flush?: FlushResult;
}

export interface StateBranch extends ArchiveShelf {
  /** The batch ids the archive's folders hold, by folder name only (ADR 0383). */
  archived(): ReadonlySet<string>;
  /**
   * Opens the state worktree, checks that a commit can be made (and signed, when the clone
   * signs), and brings the store and the branch in line. Throws `StateBranchStopError` when the
   * engine must not run.
   */
  start(): Promise<StartResult>;
  /**
   * Commits and pushes every event after the pushed-through marker, with the out docs the store
   * kept (ADR 0103); call it at every step
   * boundary. Throws `StateBranchStopError` when the push is rejected: another engine wrote.
   * A `failed` flush leaves events only in the local store, so the caller retries it on its own
   * deadline (the supervisor tick), not only at the next boundary, which may never come.
   */
  flush(): Promise<FlushResult>;
}

/** The branch the events are pushed to, unless the options name another. */
export const STATE_BRANCH = 'foedrum/state';

/** The names of the folders in `folder`; none when it is missing. */
const foldersIn = (folder: string): string[] => {
  try {
    return readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    throw error;
  }
};

/**
 * The batch ids the folders of the state worktree `worktree` hold, by their names only: the
 * archive's, and those in `batches/`, where a forget leaves one until its move. A new batch takes
 * none of them while its folder is there (ADR 0383).
 */
export const archivedIds = (worktree: string): Set<string> =>
  new Set([
    ...foldersIn(join(worktree, 'archive'))
      .filter(isArchiveDate)
      .flatMap((date) => foldersIn(join(worktree, 'archive', date))),
    ...foldersIn(join(worktree, 'batches')),
  ]);
/** The ref of the signing check's test commit; deleted again right away. */
const PROBE_REF = 'refs/foedrum/signing-check';
// Taken by every ref's delete, the signing check's at each start included (#941).
const PACKED_REFS_LOCK = 'packed-refs.lock';
/** A signing prompt that nobody answers must not hold up the start for long. */
const PROBE_TIMEOUT_MS = 10_000;
const PUSH_TIMEOUT_MS = 120_000;
// The output limit of the one call that lists the whole branch (ADR 0035).
const TREE_MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
/** Files are written next to their place and renamed, so a crash never leaves half a log. */
const TMP_SUFFIX = '.foedrum-tmp';
// A start waits for another driver's start or flush to let the writer lock go (ADR 0107), longer
// than that flush's push may take.
const WRITER_POLL_MS = 250;
const WRITER_WAIT_MS = 150_000;

export const openStateBranch = (options: StateBranchOptions): StateBranch => {
  if (options.writerWaitMs !== undefined) throw new Error('not implemented');
  const {
    store,
    clone,
    worktree,
    remote = 'origin',
    branch = STATE_BRANCH,
    out = () => {},
    sleep = (ms) => delay(ms),
    sharedWithTarget = false,
    rename: move = rename,
  } = options;
  const ref = `refs/heads/${branch}`;
  const remoteBranch = `${remote}/${branch}`;
  // --no-verify skips pre-commit and pre-push only. Every call gets core.hooksPath at an empty
  // folder Foedrum owns, next to the worktree, so no hook of the clone runs (ADR 0024). Auto gc
  // and maintenance are off, so no git outlives the writer lock and takes the branch's ref lock
  // after it (ADR 0115).
  const hooks = join(dirname(worktree), 'no-hooks');
  const git: Git = (cwd, args, gitOptions) =>
    options.git(cwd, args, {
      ...gitOptions,
      config: {
        ...gitOptions?.config,
        'core.hooksPath': hooks,
        'gc.auto': '0',
        'maintenance.auto': 'false',
      },
    });
  const emptyHooks = async (): Promise<void> => {
    await mkdir(hooks, { recursive: true });
    const found = await readdir(hooks);
    if (found.length > 0) {
      throw new Error(`The hooks folder ${hooks} must stay empty, but holds ${found.join(', ')}`);
    }
  };

  const must = async (cwd: string, args: string[], gitOptions?: GitOptions): Promise<string> => {
    const result = await git(cwd, args, gitOptions);
    if (result.code !== 0) {
      throw new Error(
        `git ${args[0]} failed: ${gitFailure(result)}${leftToTheUser(result.stderr)}`,
      );
    }
    return result.stdout;
  };
  // A packed-refs.lock a start leaves, since a local repository's gits share the clone, is the
  // user's to delete, and the failure it causes says so (ADR 0351).
  const leftToTheUser = (stderr: string): string => {
    // git writes the path its own way (with / on Windows), so the file's name is what is matched.
    if (!sharedWithTarget || cloneLocks === undefined || !stderr.includes(PACKED_REFS_LOCK)) {
      return '';
    }
    const lock = join(cloneLocks.folder, PACKED_REFS_LOCK);
    return `. Foedrum leaves it, since the attempt worktrees of a local repository use ${clone} too, outside the state branch's writer lock: a git that runs there holds it, or a git that was stopped left it: delete ${lock} once no git runs in ${clone}`;
  };
  // Every git that writes the worktree runs under the writer lock (ADR 0107), so a lock file
  // of git's found while it is held was left by a git that no longer runs: the index's and
  // HEAD's in the worktree's git folder, and the branch's and the signing check's refs in the
  // clone's common one (#306, ADR 0115), and the clone's packed-refs.lock, which a ref's delete
  // takes, unless a local repository's attempt worktrees use the clone too (#941, ADR 0351).
  const writerLock = join(dirname(worktree), 'state.lock');
  const takeWriter = async (): Promise<FileLock | undefined> => {
    await mkdir(dirname(worktree), { recursive: true });
    return takeFileLock(writerLock, 0);
  };
  const otherWriter = `another driver of this work root is writing the state worktree ${worktree}: its writer lock ${writerLock} is held`;
  type GitLocks = { names: string[]; folder: string; where: string };
  const removeLocks = async ({ names, folder, where }: GitLocks): Promise<void> => {
    for (const name of names) {
      const lock = join(folder, ...name.split('/'));
      if ((await removeStaleLock(lock, { maxAgeMs: Number.NEGATIVE_INFINITY })) === 'removed') {
        out(`removed a stale ${name} from ${where}: ${lock}`);
      }
    }
  };
  // The clone's are removed before the worktree is opened, whose add may need the branch's ref;
  // so their folder is asked of the clone, since the worktree may not exist yet (#320).
  let cloneLocks: GitLocks | undefined;
  const removeCloneLocks = async (): Promise<void> => {
    cloneLocks ??= {
      names: [`${ref}.lock`, `${PROBE_REF}.lock`, ...(sharedWithTarget ? [] : [PACKED_REFS_LOCK])],
      folder: (
        await must(clone, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
      ).trim(),
      where: "the clone's common git folder",
    };
    await removeLocks(cloneLocks);
  };
  let worktreeLocks: GitLocks | undefined;
  const removeWorktreeLocks = async (): Promise<void> => {
    worktreeLocks ??= {
      names: ['index.lock', 'HEAD.lock'],
      folder: (await must(worktree, ['rev-parse', '--absolute-git-dir'])).trim(),
      where: 'the state worktree',
    };
    await removeLocks(worktreeLocks);
  };

  const onDisk = (path: string): string => join(worktree, ...path.split('/'));
  const write = async (path: string, text: string): Promise<void> => {
    const file = onDisk(path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(`${file}${TMP_SUFFIX}`, text);
    await replaceFile(`${file}${TMP_SUFFIX}`, file);
  };
  const read = (path: string): Promise<string | undefined> =>
    readFile(onDisk(path), 'utf8').catch((error: unknown) => {
      if (errorCode(error) === 'ENOENT') return undefined;
      throw error;
    });
  /** The names of the folders in `path` of the worktree; none when it is missing. */
  const folders = async (path: string): Promise<string[]> => foldersIn(onDisk(path));
  /** The log files in the worktree. */
  const logFiles = async (): Promise<string[]> => {
    // No batches folder yet is no batches; any other failure must not look like none.
    const names = await readdir(onDisk('batches')).catch((error: unknown) => {
      if (errorCode(error) === 'ENOENT') return [];
      throw error;
    });
    return ['events.jsonl', ...names.map((name) => `batches/${name}/events.jsonl`)].filter(
      (path) => isLogPath(path) && existsSync(onDisk(path)),
    );
  };
  /** The worktree's commit; undefined before its first commit (git answers 1, nothing else). */
  const head = async (): Promise<string | undefined> => {
    const result = await git(worktree, ['rev-parse', '--verify', '-q', 'HEAD']);
    if (result.code === 1) return undefined;
    if (result.code !== 0)
      throw new Error(`Cannot read the state worktree's head: ${gitFailure(result)}`);
    return result.stdout.trim();
  };
  /** The remote branch's commit, or undefined when it does not exist. */
  const remoteHead = async (cwd: string): Promise<string | undefined> => {
    const result = await git(cwd, ['ls-remote', '--exit-code', remote, ref]);
    if (result.code === 2) return undefined;
    if (result.code !== 0) throw new Error(`Cannot read ${remoteBranch}: ${gitFailure(result)}`);
    return remoteCommitOf(result.stdout, ref);
  };

  const openWorktree = async (remoteSha: string | undefined): Promise<void> => {
    if (existsSync(join(worktree, '.git'))) {
      const current = (await must(worktree, ['symbolic-ref', '--short', 'HEAD'])).trim();
      if (current !== branch) {
        throw new Error(`The state worktree ${worktree} is on ${current}, not on ${branch}`);
      }
      return;
    }
    const local = await git(clone, ['rev-parse', '--verify', '-q', ref]);
    const add =
      local.code === 0
        ? [worktree, branch]
        : remoteSha !== undefined
          ? ['--no-track', '-b', branch, worktree, remoteSha]
          : ['--orphan', '-b', branch, worktree];
    await must(clone, ['worktree', 'add', ...add]);
  };

  // One test commit, signed when the clone signs, so a broken signing setup refuses the start
  // instead of failing every step boundary (ADR 0024).
  const checkSigning = async (): Promise<void> => {
    const config = await git(worktree, ['config', '--type=bool', '--get', 'commit.gpgsign']);
    const signing = config.code === 0 && config.stdout.trim() === 'true';
    const tree = (await must(worktree, ['write-tree'])).trim();
    // commit-tree does not read commit.gpgSign as git commit does, so it is asked to sign.
    const sign = signing ? ['-S'] : [];
    const commit = await git(
      worktree,
      ['commit-tree', ...sign, tree, '-m', 'Foedrum signing check'],
      { timeoutMs: PROBE_TIMEOUT_MS },
    );
    if (commit.code !== 0) {
      throw new StateBranchStopError(
        signing
          ? `Commit signing is on (commit.gpgSign) in ${clone}, but a test commit could not be signed without a prompt: ${gitFailure(commit)}. Make signing work non-interactively, or turn commit.gpgSign off for this clone.`
          : `A test commit in the state worktree ${worktree} failed: ${gitFailure(commit)}`,
      );
    }
    const sha = commit.stdout.trim();
    await must(worktree, ['update-ref', PROBE_REF, sha]);
    await must(worktree, ['update-ref', '-d', PROBE_REF, sha]);
  };

  // A symbolic link or submodule from the remote could lead reads and writes outside the
  // worktree; refuse the branch before anything of it is checked out (ADR 0024).
  const refuseLinks = async (remoteSha: string): Promise<void> => {
    // One entry of about 100 bytes per file, and the branch grows with every event: the runner's
    // 4 MiB default would stop every sync at about 40,000 files (ADR 0035).
    const tree = await must(clone, ['ls-tree', '-r', '-z', remoteSha], {
      maxOutputBytes: TREE_MAX_OUTPUT_BYTES,
    });
    const unsafe = unsafeEntries(tree);
    if (unsafe.length > 0) {
      throw new StateBranchStopError(
        `${remoteBranch} at ${remoteSha} holds symbolic links or submodules, which the state branch never has: ${unsafe.join(', ')}`,
      );
    }
  };

  const isAncestor = async (commit: string, of: string): Promise<boolean> => {
    const result = await git(worktree, ['merge-base', '--is-ancestor', commit, of]);
    if (result.code === 0 || result.code === 1) return result.code === 0;
    throw new Error(`Cannot tell whether ${of} contains ${commit}: ${gitFailure(result)}`);
  };

  const restore = async (localHead: string | undefined, remoteSha: string): Promise<void> => {
    const status = await must(worktree, ['status', '--porcelain', '-z', '--untracked-files=all']);
    const entries = status.split('\0').filter((entry) => entry !== '');
    if (store.lastEventId() === 0 && store.pushedThrough() === undefined) {
      // A rebuild (the database is missing or was moved aside after a stop): nothing in the
      // worktree is needed any more. Its local branch moves to the remote; the remote is never
      // touched, and a diverged local commit stays in the reflog.
      await must(worktree, ['reset', '-q', '--hard', remoteSha]);
      for (const entry of entries) {
        if (entry.startsWith('?? ') && isLogPath(entry.slice(3))) {
          await removeTree(onDisk(entry.slice(3)));
        }
      }
    } else {
      // Untracked out docs may stay; anything else would be lost or mixed into the logs.
      const changed = entries.filter(
        (entry) => !entry.startsWith('?? ') || isLogPath(entry.slice(3)),
      );
      if (changed.length > 0) {
        throw new StateBranchStopError(
          `The state worktree ${worktree} has changes that a rebuild would lose: ${changed.join(', ')}`,
        );
      }
    }
    if ((await head()) !== remoteSha) {
      const merged = await git(worktree, ['merge', '--ff-only', '-q', remoteSha]);
      if (merged.code !== 0) {
        throw new StateBranchStopError(
          `The state worktree at ${localHead ?? 'no commit'} cannot fast-forward to ${remoteBranch} at ${remoteSha}: ${gitFailure(merged)}`,
        );
      }
    }
    const files = await Promise.all(
      (await logFiles()).map(async (path) => ({ path, text: (await read(path)) ?? '' })),
    );
    store.restore(planCatchUp(mergeLogs(files), store.eventsAfter(0)), remoteSha);
  };

  /** `checkAll` also checks log files no pending event goes to (ADR 0024: a recovery flush). */
  const flushNow = async (checkAll: boolean): Promise<FlushResult> => {
    const from = store.pushedThrough()?.eventId ?? 0;
    const pending = store.eventsAfter(from);
    // Read after the events: the out doc of a pending step.finished was kept before it (ADR 0103).
    const outDocs = store.keptOutDocs();
    // Out docs alone are pushed too: one kept after its events were pushed waits for no event.
    if (pending.length === 0 && outDocs.length === 0) return { kind: 'unchanged' };
    const through = pending.at(-1)?.id ?? from;
    const paths = new Set(pending.map((stored) => logPathOf(stored.event)));
    if (checkAll) for (const path of await logFiles()) paths.add(path);
    const current = new Map(
      await Promise.all([...paths].map(async (path) => [path, await read(path)] as const)),
    );
    for (const file of planFlush(current, pending, from, outDocs)) {
      await write(file.path, file.text);
    }
    // The branch holds the same bytes on every machine, whatever core.autocrlf says.
    if (!existsSync(onDisk('.gitattributes'))) await write('.gitattributes', '* -text\n');

    await must(worktree, ['add', '-A', '--', '.', `:(exclude,glob)**/*${TMP_SUFFIX}`]);
    const staged = await git(worktree, ['diff', '--cached', '--quiet']);
    if (staged.code !== 0 && staged.code !== 1) {
      throw new Error(`git diff failed: ${gitFailure(staged)}`);
    }
    let commit = await head();
    if (staged.code === 1) {
      const before = commit;
      const committed = await git(worktree, [
        'commit',
        '--no-verify',
        '-q',
        '-m',
        commitMessage(pending),
      ]);
      if (committed.code !== 0) return { kind: 'failed', reason: gitFailure(committed) };
      // A user's pack-refs whose ref lock was removed as stale can set the branch back to its
      // packed value after the commit (ADR 0115): then the events are not on it.
      commit = await head();
      if (commit === before) {
        return { kind: 'failed', reason: `git commit left ${ref} at ${before ?? 'no commit'}` };
      }
    }
    if (commit === undefined) throw new Error(`The state worktree ${worktree} has no commit`);

    // The commit itself, not the branch, which that pack-refs can still set back before the push.
    const pushed = await git(
      worktree,
      ['push', '--porcelain', '--no-verify', remote, `${commit}:${ref}`],
      { timeoutMs: PUSH_TIMEOUT_MS },
    );
    const outcome = classifyPush(pushed);
    switch (outcome) {
      case 'pushed':
        store.withTransaction((tx) => {
          tx.markPushed({ eventId: through, commit });
          // The branch has them now; a crash before this writes them again, with the same text.
          tx.forgetOutDocs(outDocs);
        });
        return { kind: 'pushed', through, commit };
      case 'rejected': {
        const moved = await remoteHead(worktree).catch(() => undefined);
        const what = pending.length > 0 ? `events ${from + 1}–${through}` : 'out docs only';
        throw new StateBranchStopError(
          `Another engine pushed to the state branch: ${remoteBranch} is at ${moved ?? 'an unknown commit'}, ` +
            `and this engine's head ${commit} with ${what} cannot be pushed. ` +
            'The engine stops; Foedrum never merges or rewrites state history.',
        );
      }
      case 'secret':
        throw new StateBranchStopError(
          secretRefusal({ commit, from: from + 1, through, stderr: pushed.stderr }),
        );
      case 'failed':
        return { kind: 'failed', reason: gitFailure(pushed) };
      default: {
        const unknown: never = outcome;
        throw new Error(`Unknown push outcome ${String(unknown)}`);
      }
    }
  };

  const startNow = async (): Promise<StartResult> => {
    await emptyHooks();
    const remoteSha = await remoteHead(clone);
    if (remoteSha !== undefined) {
      await must(clone, ['fetch', '--no-tags', remote, `+${ref}:refs/remotes/${remoteBranch}`]);
    }
    if (remoteSha !== undefined) await refuseLinks(remoteSha);
    await removeCloneLocks();
    await openWorktree(remoteSha);
    await removeWorktreeLocks();
    await checkSigning();
    const pushed = store.pushedThrough();
    const localHead = await head();
    const pushedReachesRemote =
      pushed !== undefined &&
      remoteSha !== undefined &&
      (pushed.commit === remoteSha || (await isAncestor(pushed.commit, remoteSha)));
    const decision = decideStart({
      branch: remoteBranch,
      lastEventId: store.lastEventId(),
      pushed,
      localHead,
      remoteHead: remoteSha,
      pushedReachesRemote,
    });
    switch (decision.kind) {
      case 'ready':
        return { decision: 'ready' };
      case 'flush':
        return { decision: 'flush', flush: await flushNow(localHead !== pushed?.commit) };
      case 'restore':
        await restore(localHead, remoteSha as string);
        return { decision: 'restore' };
      case 'stop':
        throw new StateBranchStopError(decision.reason);
      default: {
        const unknown: never = decision;
        throw new Error(`Unknown start decision ${JSON.stringify(unknown)}`);
      }
    }
  };

  // One start or flush at a time in this process: a second flush waits and then pushes what is
  // left. The writer lock keeps out the other processes of the work root (ADR 0107).
  let queue: Promise<unknown> = Promise.resolve();
  const serialized = <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run);
    queue = next.catch(() => undefined);
    return next;
  };
  const asWriter = async <T>(lock: FileLock, run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } finally {
      lock.release();
    }
  };
  // A change of the worktree outside a flush waits for none: the effect that asks it is retried.
  const asTheWriter = (run: () => Promise<void>): Promise<void> =>
    serialized(async () => {
      const lock = await takeWriter();
      if (lock === undefined) throw new Error(otherWriter);
      return asWriter(lock, run);
    });

  return {
    start: () =>
      serialized(async () => {
        let lock = await takeWriter();
        for (let waited = 0; lock === undefined; waited += WRITER_POLL_MS) {
          if (waited >= WRITER_WAIT_MS) {
            throw new StateBranchStopError(
              `For ${WRITER_WAIT_MS / 1000} s, ${otherWriter}. The engine does not start; try again once that driver's flush is done.`,
            );
          }
          await sleep(WRITER_POLL_MS);
          lock = await takeWriter();
        }
        return asWriter(lock, startNow);
      }),

    // Another driver's flush may push this one's events too; the caller retries on its deadline.
    flush: () =>
      serialized(async () => {
        const lock = await takeWriter();
        if (lock === undefined) return { kind: 'failed', reason: otherWriter };
        return asWriter(lock, async () => {
          await removeCloneLocks();
          await removeWorktreeLocks();
          return flushNow(false);
        });
      }),

    // The next flush commits what these change, with the rack attempt's events (ADR 0383).
    shelve: (batchIds, date, known) =>
      asTheWriter(async () => {
        const named = new Set(batchIds);
        for (const name of await folders('batches')) {
          if (!PathSafeId.safeParse(name).success || (!named.has(name) && known(name))) continue;
          const to = onDisk(archivePath(date, name));
          if (existsSync(to)) continue;
          await mkdir(dirname(to), { recursive: true });
          await replaceFile(onDisk(`batches/${name}`), to, { rename: move, sleep });
        }
      }),
    dates: async () => (await folders('archive')).filter(isArchiveDate),
    drop: (dates) =>
      asTheWriter(async () => {
        for (const date of dates) await removeTree(onDisk(archivePath(date)));
      }),
    archived: () => archivedIds(worktree),
  };
};
