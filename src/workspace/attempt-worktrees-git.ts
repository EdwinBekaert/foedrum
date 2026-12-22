// The attempt worktree manager's shell (docs/design/engine/worktrees.md): gathers facts from git
// and the attempts root, and carries out what attempt-worktrees.ts decides. Git runs only through
// the injected `Git`, so unit tests pass a fake one.

import { type Dirent, existsSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, realpath, rm, rmdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { cannotReachGitHub } from '../github/unreachable.ts';
import { errorCode, messageOf } from '../platform/errors.ts';
import { removeStaleIndexLock, removeStaleLock } from '../platform/index-lock.ts';
import { pathInside, samePath } from '../platform/paths.ts';
import { removeTree } from '../platform/remove.ts';
import { type Rename, replaceFile } from '../platform/replace-file.ts';
import type { RepositorySource } from '../schemas/brewery-config.ts';
import { isCommitSha, isShortCommit, noCommitSha } from '../schemas/store.ts';
import {
  type Action,
  type AttemptRef,
  attemptBranch,
  attemptFolder,
  type BatchFolderFact,
  type Claims,
  isLeased,
  isOwnGitDir,
  type ListedFact,
  managedClonePath,
  ORDERS_FOLDER,
  parseAttemptFolder,
  parseCheckoutFolder,
  planCheckout,
  planCheckoutClean,
  planClean,
  planOwnGitDirs,
  planWorktree,
  repoFolder,
  type Target,
  worktreeStatus,
} from './attempt-worktrees.ts';
import { commonDirOf, inClone, type OwnRemote } from './clone-git.ts';
import { type Git, type GitOptions, gitFailure } from './git.ts';
import { type ListedWorktree, parseWorktreeList } from './worktree-list.ts';
import { readRecords } from './worktree-records.ts';
import type { FolderState } from './worktree-removal.ts';
import { gitThrough, removeWorktree, statusOf } from './worktree-removal-git.ts';

export interface AttemptWorktreesOptions {
  git: Git;
  /** Foedrum's work root, outside the Brewery checkout (default `~/.foedrum/<brewery>/`). */
  workRoot: string;
  /** `owner/name` of the repository the attempts write in. */
  repo: string;
  /**
   * The repository the worktrees are added to: the user's clone (`source: local`) or the
   * managed clone (`source: managed`, from `ensureManagedClone`).
   */
  clone: string;
  /**
   * The remote as Foedrum names it: its `root` is where the base fetch makes its git directories,
   * which the cleanup clears of what a stopped call left.
   */
  own: OwnRemote;
  /** The clock for the age of a stale lock file of git's. */
  now?: () => number;
}

/** An attempt's worktree: where it is, its branch, and the commit it was at when made. */
export interface AttemptWorktree {
  path: string;
  branch: string;
  commit: string;
}

/** A Brewery order's checkout of a repository: where it is, and the commit it is at. */
export interface Checkout {
  path: string;
  commit: string;
}

/** One line per item: what a cleanup removed, kept (with the reason) and could not remove. */
export interface CleanReport {
  done: string[];
  kept: string[];
  failed: string[];
}

/** What `fromCommit` made: the worktree, or that its commit is gone from the clone and the remote. */
export type StartCommit = { kind: 'made'; worktree: AttemptWorktree } | { kind: 'gone' };

export interface AttemptWorktrees {
  /** The folder the repository's attempt worktrees live in. */
  readonly root: string;
  /**
   * Fetches, then gives a new attempt its worktree on its own branch at `base` (a commit or a
   * ref such as `origin/main`). Call it only for an attempt whose lease the caller holds and
   * that has not started. Throws when something of the attempt is in the way.
   */
  create(ref: AttemptRef, base: string): Promise<AttemptWorktree>;
  /**
   * Gives a resumed attempt its worktree back: the one that is there, or a new one on
   * its branch, or at `commit` when the branch is gone. Throws when that cannot be done.
   */
  recreate(ref: AttemptRef, commit: string): Promise<AttemptWorktree>;
  /**
   * Gives an attempt its worktree at the full commit sha `sha`: the commit as the clone has it, or
   * fetched by sha from the remote into no ref when the clone lacks it. Answers `gone` when the
   * remote cannot bring it. Throws for a `sha` that is no full commit sha, and when the worktree
   * cannot be made.
   */
  fromCommit(ref: AttemptRef, sha: string): Promise<StartCommit>;
  /**
   * The commit the branch of the attempt is at, read in the clone: the tip a step's commits end at
   * once the cleanup has removed the branch. Throws when the branch is not there.
   */
  tip(ref: AttemptRef): Promise<string>;
  /**
   * The commit `base` (a ref such as `origin/main`) is at in the clone now, read with no fetch: the
   * tip the fetch of `create` just left, which a base merge takes instead of fetching the base a
   * second time. Throws when `base` is no commit of the clone.
   */
  baseTip?(base: string): Promise<string>;
  /**
   * The full sha of the commit that the 12 hexadecimal characters `prefix` name in the clone, read
   * after the fetch of `create`; `undefined` when the clone holds no such commit or more than one.
   * Throws for a `prefix` that is not 12 hexadecimal characters, so nothing else reaches git.
   */
  resolveCommit?(prefix: string): Promise<string | undefined>;
  /**
   * Fetches the clone's remote, one fetch at a time with `create`'s: a plan's check reads a base
   * the clone has no ref of yet. Throws when the fetch fails.
   */
  fetch(): Promise<void>;
  /**
   * Gives a read-only attempt of a Brewery order the checkout `name` of this repository in its
   * folder under `<workRoot>/brewery-orders/`: a detached worktree at `target`'s base
   * after a fetch, or at its recorded commit when it resumes. Throws when that cannot be done.
   */
  checkout(ref: AttemptRef, name: string, target: Target): Promise<Checkout>;
  /**
   * Removes the worktrees, folders and local branches that nothing claims, stale index.lock
   * files of kept worktrees no attempt runs in, and the git directories of its own that a
   * stopped call left over an hour ago. At engine start without `batchId` (crash
   * repair); with it, when that batch has ended.
   */
  clean(claims: Claims, scope?: { batchId?: string }): Promise<CleanReport>;
}

/**
 * A fetch of a large repository takes a while, and so does a checkout from a partial clone,
 * which downloads every file then; a stalled one must still end.
 */
export const FETCH_TIMEOUT_MS = 300_000;
/** The first clone of a large repository takes longer still. */
const CLONE_TIMEOUT_MS = 1_800_000;
const PACKED_REFS_LOCK = 'packed-refs.lock';

const lines = (text: string): string[] => text.split(/\r?\n/).filter((line) => line !== '');

// The output of a git call that must succeed.
const must = async (
  git: Git,
  cwd: string,
  args: string[],
  options?: GitOptions,
): Promise<string> => {
  const result = await git(cwd, args, options);
  // `worktree list` or `worktree add`, not just `worktree`.
  const command = args.slice(0, args[0] === 'worktree' ? 2 : 1).join(' ');
  if (result.code !== 0) throw new Error(`git ${command} failed: ${gitFailure(result)}`);
  return result.stdout;
};

const entriesOf = (path: string) =>
  readdir(path, { withFileTypes: true }).catch((error: unknown) => {
    if (errorCode(error) === 'ENOENT') return [];
    throw error;
  });

// The folders below the attempts root: `<stepId>/<attempt>` per batch, and whatever is not a
// step folder as it is.
const readBatchFolders = async (root: string): Promise<BatchFolderFact[]> => {
  const folders: BatchFolderFact[] = [];
  for (const batch of await entriesOf(root)) {
    if (!batch.isDirectory()) continue;
    const attempts: string[] = [];
    for (const step of await entriesOf(join(root, batch.name))) {
      if (!step.isDirectory()) attempts.push(step.name);
      else {
        for (const attempt of await entriesOf(join(root, batch.name, step.name))) {
          attempts.push(`${step.name}/${attempt.name}`);
        }
      }
    }
    const withGit = attempts.filter((entry) =>
      existsSync(join(root, batch.name, ...entry.split('/'), '.git')),
    );
    folders.push({ batchId: batch.name, attempts, withGit });
  }
  return folders;
};

// Removes a folder and the empty folders below it; false, removing nothing more, when anything
// else is in it.
const removeEmptyFolders = async (path: string): Promise<boolean> => {
  for (const entry of await entriesOf(path)) {
    if (!entry.isDirectory() || !(await removeEmptyFolders(join(path, entry.name)))) return false;
  }
  // Retried like any removal while Windows still holds the folder; gone already is fine.
  await removeTree(path, { removePath: rmdir }).catch((error: unknown) => {
    if (errorCode(error) !== 'ENOENT') throw error;
  });
  return true;
};

/** The file system calls the cleanup of the git directories makes; injected by tests. */
export interface OwnGitDirsIo {
  lstat: (path: string) => Promise<{ mtimeMs: number }>;
  remove: (path: string) => Promise<void>;
}

const OWN_GIT_DIRS_IO: OwnGitDirsIo = { lstat, remove: (path) => removeTree(path) };

/** Removes the git directories of its own that a stopped call left in `root`. */
export const cleanOwnGitDirs = async (
  root: string,
  now: number,
  report: CleanReport,
  io: OwnGitDirsIo = OWN_GIT_DIRS_IO,
): Promise<void> => {
  let listed: Dirent[];
  try {
    listed = await entriesOf(root);
  } catch (error) {
    report.failed.push(`could not clean the git directories in ${root}: ${messageOf(error)}`);
    return;
  }
  const entries = [];
  // Only a candidate is read: nothing else in the root is touched, not even by an lstat.
  for (const entry of listed.filter((each) => isOwnGitDir(each.name, each.isDirectory()))) {
    try {
      const { mtimeMs } = await io.lstat(join(root, entry.name));
      entries.push({ name: entry.name, directory: true, modifiedMs: mtimeMs });
    } catch (error) {
      // Gone since the listing, as a running call removes its own, or still going on Windows,
      // whose delete-pending entry fails with EPERM: nothing left to judge.
      const code = errorCode(error);
      if (code !== 'ENOENT' && code !== 'EPERM') {
        report.failed.push(`could not clean git directory ${entry.name}: ${messageOf(error)}`);
      }
    }
  }
  const names = planOwnGitDirs(entries, now);
  for (const name of names) {
    try {
      await io.remove(join(root, name));
      report.done.push(`removed git directory ${name}: a stopped call left it`);
    } catch (error) {
      report.failed.push(`could not clean git directory ${name}: ${messageOf(error)}`);
    }
  }
};

/** The clone's remote the fetch reaches, the one git clones from. */
export const REMOTE = 'origin';

/**
 * The fetch of a clone that worktrees are added to. With `--prune`, a branch the remote deleted and
 * made again as a folder never stops it. No maintenance that would outlive the call, and no
 * submodule's remote.
 */
export const CLONE_FETCH_ARGS = [
  'fetch',
  '--quiet',
  '--prune',
  '--no-auto-maintenance',
  '--no-recurse-submodules',
];

export const openAttemptWorktrees = (options: AttemptWorktreesOptions): AttemptWorktrees => {
  const { workRoot, repo, clone, own, now = Date.now } = options;
  const git = inClone(options.git);
  const root = join(workRoot, repoFolder(repo), 'attempts');
  const okGit = gitThrough(git);
  // git lists worktrees by their real path, so the attempts root is compared through links
  // (a work root on a linked folder, macOS /var for /private/var).
  const realRoot = async (): Promise<string> => {
    await mkdir(workRoot, { recursive: true });
    return join(await realpath(workRoot), repoFolder(repo), 'attempts');
  };
  // The folder of the Brewery orders' checkouts, shared by every repository.
  const realOrders = async (): Promise<string> => {
    await mkdir(workRoot, { recursive: true });
    return join(await realpath(workRoot), ORDERS_FOLDER);
  };
  const listWorktrees = async () =>
    parseWorktreeList(await must(git, clone, ['worktree', 'list', '--porcelain', '-z']));
  const commonDir = commonDirOf(options.git, clone);
  const readRecordsOfClone = async () => readRecords(await commonDir());
  const recordOf = (records: { dir: string; folder: string | undefined }[], path: string) =>
    records.find(({ folder }) => folder !== undefined && samePath(folder, path))?.dir;
  // Whether the folder's .git file names its record. A brewer can rewrite that file, and git
  // run there would read the repository it names, core.fsmonitor and all.
  const pointsAt = async (path: string, record: string): Promise<boolean> => {
    const dotGit = join(path, '.git');
    if (!(await lstat(dotGit)).isFile()) return false;
    const gitdir = /^gitdir: (.+)$/m.exec(await readFile(dotGit, 'utf8'))?.[1]?.trim();
    return gitdir !== undefined && samePath(resolve(path, gitdir), record);
  };
  // The state of a worktree folder, with git run against its record only, never by
  // discovery from inside the folder. With `outDoc`, that untracked file alone still counts as
  // clean, and is named.
  const stateOf = async (
    path: string,
    record: string | undefined,
    outDoc?: string,
  ): Promise<{ state: FolderState; outDoc?: string }> => {
    if (!existsSync(path)) return { state: 'gone' };
    if (!existsSync(join(path, '.git'))) return { state: 'no-git' };
    if (record === undefined || !(await pointsAt(path, record))) return { state: 'foreign' };
    const status = await statusOf(okGit, clone, record, path);
    return status.ok ? worktreeStatus(status.stdout, outDoc) : { state: 'dirty' };
  };
  // One fetch at a time: concurrent fetches in one clone fail on git's ref locks.
  let fetching: Promise<unknown> = Promise.resolve();
  const fetchSerially = <T>(run: () => Promise<T>): Promise<T> => {
    const fetched = fetching.then(run);
    fetching = fetched.catch(() => undefined);
    return fetched;
  };
  const fetchOnce = (): Promise<string> =>
    fetchSerially(() =>
      must(git, clone, [...CLONE_FETCH_ARGS, REMOTE], { timeoutMs: FETCH_TIMEOUT_MS }),
    );
  const commitOf = async (revision: string): Promise<string | undefined> => {
    const args = ['rev-parse', '--verify', '--quiet', '--end-of-options', `${revision}^{commit}`];
    const resolved = await git(clone, args);
    return resolved.code === 0 ? resolved.stdout.trim() : undefined;
  };
  const baseCommit = async (base: string): Promise<string> => {
    const resolved = await commitOf(base);
    if (resolved === undefined) throw new Error(`The base ${base} is no commit in ${clone}`);
    return resolved;
  };

  // Whether the clone has the object: exit 0 says it does, 1 that it does not, and any other end is
  // git failing. The bare sha has no `^{commit}`, which makes git end 128 for a missing object, and
  // no lazy fetch, so a partial clone brings nothing by itself outside the fetch chain.
  const hasCommit = async (sha: string): Promise<boolean> => {
    const looked = await git(clone, ['cat-file', '-e', sha], { env: { GIT_NO_LAZY_FETCH: '1' } });
    if (looked.code === 0 || looked.code === 1) return looked.code === 0;
    throw new Error(`git cat-file failed: ${gitFailure(looked)}`);
  };

  const attach = async (ref: AttemptRef, target: Target): Promise<AttemptWorktree> => {
    const branch = attemptBranch(ref);
    const inside = attemptFolder(ref);
    const path = join(await realRoot(), ...inside.split('/'));
    const worktrees = await listWorktrees();
    const tip = await git(clone, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
    const branchTip = tip.code === 0 ? tip.stdout.trim() : undefined;
    const here = worktrees.find((worktree) => samePath(worktree.path, path));
    let listed: ListedFact | undefined;
    if (here !== undefined) {
      const record = recordOf(await readRecordsOfClone(), here.path);
      listed = { ...here, inside, state: (await stateOf(here.path, record)).state, record };
    }
    const checkedOutAt = worktrees.find(
      (worktree) => worktree.branch === branch && !samePath(worktree.path, path),
    )?.path;
    const facts = { listed, folderExists: existsSync(path), branchTip, checkedOutAt };
    const plan = planWorktree(ref, facts, target);
    switch (plan.kind) {
      case 'reuse':
        return { path, branch, commit: branchTip ?? '' };
      case 'refuse':
        throw new Error(`Attempt ${inside} cannot get its worktree: ${plan.reason}`);
      case 'add': {
        if (plan.prune !== undefined) {
          await removeWorktree(okGit, clone, { kind: 'prune', record: plan.prune });
        }
        const args = plan.newBranch ? ['-b', branch, '--', path, plan.at] : ['--', path, branch];
        await must(git, clone, ['worktree', 'add', ...args], { timeoutMs: FETCH_TIMEOUT_MS });
        return { path, branch, commit: plan.newBranch ? plan.at : (branchTip ?? '') };
      }
      default: {
        const unknown: never = plan;
        throw new Error(`Unknown plan ${JSON.stringify(unknown)}`);
      }
    }
  };

  // Carries out one action; the line it reports, if any.
  const carryOut = async (action: Action): Promise<string | undefined> => {
    switch (action.kind) {
      case 'remove':
        await removeWorktree(okGit, clone, action);
        return `removed worktree ${action.label}`;
      case 'finish':
        await removeWorktree(okGit, clone, action);
        return `finished removing worktree ${action.label}: its .git file was gone`;
      case 'prune':
        await removeWorktree(okGit, clone, action);
        return `pruned stale worktree ${action.label}: folder is gone`;
      case 'remove-folder':
        await removeTree(action.path);
        return `removed folder ${action.label}: git does not know it as a worktree`;
      case 'remove-batch-folder':
        return (await removeEmptyFolders(action.path))
          ? `removed batch folder ${action.label}`
          : undefined;
      case 'delete-branch':
        // Only while it still points where the facts saw it; its config section goes too.
        await must(git, clone, ['update-ref', '-d', `refs/heads/${action.branch}`, action.tip]);
        await git(clone, ['config', '--remove-section', `branch.${action.branch}`]);
        return `deleted branch ${action.branch}`;
      case 'index-lock':
        return (await removeStaleIndexLock(action.gitDir, { now })) === 'removed'
          ? `removed a stale index.lock of worktree ${action.label}`
          : undefined;
      default: {
        const unknown: never = action;
        throw new Error(`Unknown action ${JSON.stringify(unknown)}`);
      }
    }
  };

  // Every ref's delete takes packed-refs.lock. The clone's own gits take no lock of Foedrum's, so
  // only its age tells a stopped git's lock from a running one's
  // (docs/design/engine/worktrees.md).
  const removeStalePackedRefsLock = async (lock: string, report: CleanReport): Promise<void> => {
    try {
      if ((await removeStaleLock(lock, { now })) === 'removed') {
        report.done.push(`removed a stale ${PACKED_REFS_LOCK} of the clone: ${lock}`);
      }
    } catch (error) {
      report.failed.push(`could not clean ${lock}: ${messageOf(error)}`);
    }
  };

  // Removes this clone's checkouts of the Brewery orders that ended, then each such order's folder
  // once nothing is left in it: the last repository's cleanup empties it.
  const cleanCheckouts = async (
    listed: ListedWorktree[],
    records: { dir: string; folder: string | undefined }[],
    claims: Claims,
    scope: { batchId?: string },
    report: CleanReport,
  ): Promise<void> => {
    const orders = await realOrders();
    const checkouts: (ListedFact & { inside: string })[] = [];
    for (const worktree of listed) {
      const inside = pathInside(orders, worktree.path);
      if (inside === undefined) continue;
      const record = recordOf(records, worktree.path);
      checkouts.push({ ...worktree, inside, ...(await stateOf(worktree.path, record)), record });
    }
    const plan = planCheckoutClean(checkouts, claims, scope);
    report.kept.push(...plan.kept);
    for (const action of plan.actions) {
      try {
        await removeWorktree(okGit, clone, action);
        report.done.push(`removed checkout ${action.label}`);
      } catch (error) {
        report.failed.push(`could not clean checkout ${action.label}: ${messageOf(error)}`);
      }
    }
    for (const batch of await entriesOf(orders)) {
      const batchId = batch.name;
      if (!batch.isDirectory() || claims.batches.get(batchId) === 'live') continue;
      if (scope.batchId !== undefined && scope.batchId !== batchId) continue;
      try {
        // The out doc a read-only attempt wrote in its folder goes first, unless it still runs.
        const folder = join(orders, batchId);
        // A checkout still there, this clone's kept one or another clone's, keeps the folder whole.
        let holdsCheckout = false;
        for (const step of await entriesOf(folder)) {
          if (!step.isDirectory()) continue;
          for (const attempt of await entriesOf(join(folder, step.name))) {
            const inside = `${batchId}/${step.name}/${attempt.name}`;
            const path = join(folder, step.name, attempt.name);
            if (attempt.isDirectory()) {
              for (const checkout of await entriesOf(path)) {
                if (existsSync(join(path, checkout.name, '.git'))) holdsCheckout = true;
              }
            }
            const ref = parseAttemptFolder(inside);
            const outDoc = claims.outDocs?.get(inside);
            if (ref === undefined || outDoc === undefined || isLeased(claims, ref)) continue;
            const file = join(path, outDoc);
            if ((await lstat(file).catch(() => undefined))?.isFile() === true) await rm(file);
          }
        }
        if (!holdsCheckout && (await removeEmptyFolders(folder))) {
          report.done.push(`removed Brewery order folder ${batchId}`);
        }
      } catch (error) {
        report.failed.push(`could not clean Brewery order folder ${batchId}: ${messageOf(error)}`);
      }
    }
  };

  return {
    root,
    async fetch() {
      await fetchOnce();
    },
    async create(ref, base) {
      attemptBranch(ref);
      await fetchOnce();
      return attach(ref, { kind: 'new', base: await baseCommit(base) });
    },
    async recreate(ref, commit) {
      attemptBranch(ref);
      // A recorded commit comes from the state branch: never let it pass as an option.
      const resolved = await commitOf(commit);
      if (resolved === undefined) throw new Error(`The commit ${commit} is no commit in ${clone}`);
      return attach(ref, { kind: 'resume', commit: resolved });
    },
    async fromCommit(ref, sha) {
      // The sha comes from the state branch and goes to a fetch with the engine's credentials.
      if (!isCommitSha(sha)) throw new Error(noCommitSha(sha));
      attemptBranch(ref);
      if (!(await hasCommit(sha))) {
        // No `--prune` and no destination: the commit is wanted, not a ref. A failed fetch is no
        // answer of its own: the look after it says whether the commit came.
        const byShaArgs = ['fetch', '--quiet', '--no-auto-maintenance', '--no-recurse-submodules'];
        const fetched = await fetchSerially(() =>
          git(clone, [...byShaArgs, '--end-of-options', REMOTE, sha], {
            timeoutMs: FETCH_TIMEOUT_MS,
          }),
        );
        if (!(await hasCommit(sha))) {
          // A commit that did not come because GitHub is down is not gone.
          const why = `git fetch failed: ${gitFailure(fetched)}`;
          if (fetched.code !== 0 && cannotReachGitHub(why)) throw new Error(why);
          return { kind: 'gone' };
        }
      }
      return { kind: 'made', worktree: await attach(ref, { kind: 'resume', commit: sha }) };
    },
    baseTip: baseCommit,
    async resolveCommit(prefix) {
      // The name comes from a branch others may write to: nothing but 12 hex characters is a revision.
      if (!isShortCommit(prefix)) {
        throw new Error(
          `The commit name ${JSON.stringify(prefix)} is not 12 hexadecimal characters`,
        );
      }
      // git reads a name that is also a tag or a branch of the clone as that ref, so the answer must
      // be a commit that starts with the name.
      const full = await commitOf(prefix);
      return full?.startsWith(prefix) === true ? full : undefined;
    },
    async tip(ref) {
      const branch = attemptBranch(ref);
      const tip = await commitOf(`refs/heads/${branch}`);
      if (tip === undefined) throw new Error(`The branch ${branch} is no branch of ${clone}`);
      return tip;
    },
    async checkout(ref, name, target) {
      const inside = `${attemptFolder(ref)}/${name}`;
      if (parseCheckoutFolder(inside) === undefined) {
        throw new Error(`The checkout ${JSON.stringify(name)} has no folder name`);
      }
      const revision = target.kind === 'new' ? target.base : target.commit;
      if (target.kind === 'new') await fetchOnce();
      // A recorded commit comes from the state branch: never let it pass as an option.
      const resolved = await commitOf(revision);
      if (resolved === undefined)
        throw new Error(`The commit ${revision} is no commit in ${clone}`);
      const path = join(await realOrders(), ...inside.split('/'));
      const here = (await listWorktrees()).find((worktree) => samePath(worktree.path, path));
      let listed: Pick<ListedFact, 'state' | 'branch' | 'record'> | undefined;
      if (here !== undefined) {
        const record = recordOf(await readRecordsOfClone(), here.path);
        listed = { branch: here.branch, record, state: (await stateOf(here.path, record)).state };
      }
      const at =
        target.kind === 'new'
          ? { kind: 'new' as const, base: resolved }
          : { kind: 'resume' as const, commit: resolved };
      const plan = planCheckout(inside, { listed, exists: existsSync(path) }, at);
      switch (plan.kind) {
        case 'reuse':
          return { path, commit: resolved };
        case 'refuse':
          throw new Error(`Attempt ${attemptFolder(ref)} cannot get its checkout: ${plan.reason}`);
        case 'add': {
          if (plan.prune !== undefined) {
            await removeWorktree(okGit, clone, { kind: 'prune', record: plan.prune });
          }
          await mkdir(dirname(path), { recursive: true });
          const args = ['worktree', 'add', '--detach', '--', path, plan.at];
          await must(git, clone, args, { timeoutMs: FETCH_TIMEOUT_MS });
          return { path, commit: plan.at };
        }
        default: {
          const unknown: never = plan;
          throw new Error(`Unknown plan ${JSON.stringify(unknown)}`);
        }
      }
    },
    async clean(claims, scope = {}) {
      const root = await realRoot();
      const records = await readRecordsOfClone();
      const worktrees: ListedFact[] = [];
      const listed = await listWorktrees();
      for (const worktree of listed) {
        const inside = pathInside(root, worktree.path);
        const record = recordOf(records, worktree.path);
        // The out doc of the attempt that made it, which every attempt that ran here wrote, as
        // they continue its session.
        const ref = inside === undefined ? undefined : parseAttemptFolder(inside);
        const outDoc = ref && claims.outDocs?.get(`${ref.batchId}/${ref.stepId}/${ref.attempt}`);
        const status =
          inside === undefined
            ? { state: 'unchecked' as const }
            : await stateOf(worktree.path, record, outDoc);
        worktrees.push({ ...worktree, inside, ...status, record });
      }
      const format = '--format=%(refname:lstrip=2)%00%(objectname)';
      const refs = await must(git, clone, ['for-each-ref', format, 'refs/heads/foedrum/']);
      const branches = lines(refs).map((line) => {
        const [name = '', tip = ''] = line.split('\0');
        return { name, tip };
      });
      const folders = await readBatchFolders(root);
      const plan = planClean({ worktrees, branches, folders }, claims, root, scope);

      const report: CleanReport = { done: [], kept: plan.kept, failed: [] };
      const packedRefsLock = join(await commonDir(), PACKED_REFS_LOCK);
      await removeStalePackedRefsLock(packedRefsLock, report);
      for (const action of plan.actions) {
        // A worktree's branch is deleted only once the worktree is gone.
        const steps: Action[] = [action];
        if ('branch' in action && action.kind !== 'delete-branch' && action.branch !== undefined) {
          const { name, tip } = action.branch;
          steps.push({ kind: 'delete-branch', branch: name, tip });
        }
        for (const step of steps) {
          try {
            const line = await carryOut(step);
            if (line !== undefined) report.done.push(line);
          } catch (error) {
            const item = step.kind === 'delete-branch' ? `branch ${step.branch}` : step.label;
            const message = messageOf(error);
            // git writes the path its own way, so the file's name is what is matched.
            const what = message.includes(PACKED_REFS_LOCK)
              ? `. A git that runs in the clone holds it, or a stopped one left it: delete ${packedRefsLock} once no git runs in ${clone}`
              : '';
            report.failed.push(`could not clean ${item}: ${message}${what}`);
            break;
          }
        }
      }
      await cleanCheckouts(listed, records, claims, scope, report);
      await cleanOwnGitDirs(own.root, now(), report);
      return report;
    },
  };
};

export interface ManagedCloneOptions {
  git: Git;
  workRoot: string;
  repo: string;
  /** Where to clone from. */
  url: string;
  /** A local clone to borrow objects from (`--reference`). */
  reference?: string;
  /** The rename that moves the finished clone into place; default the file system's. */
  rename?: Rename;
}

// A URL as it may be shown: without a user name or password, which may be a token.
const withoutCredentials = (url: string): string => {
  const parsed = URL.parse(url);
  if (parsed === null || (parsed.username === '' && parsed.password === '')) return url;
  parsed.username = '';
  parsed.password = '';
  return parsed.toString();
};

/** The clone a repository's attempt worktrees are added to: the user's, or the managed one. */
export const worktreeClonePath = (
  workRoot: string,
  repository: { repo: string; source: RepositorySource; clone?: string },
): string => {
  if (repository.source === 'managed') return managedClonePath(workRoot, repository.repo);
  // serveSetup refuses it before anything opens; never git in the working directory instead.
  if (repository.clone === undefined) {
    throw new Error(`The local repository ${repository.repo} names no clone`);
  }
  return repository.clone;
};

/**
 * The repository's managed clone (`source: managed`): a bare partial clone in the work
 * root, made once. Returns its path.
 */
export const ensureManagedClone = async (options: ManagedCloneOptions): Promise<string> => {
  const { git, workRoot, repo, url, reference } = options;
  const path = managedClonePath(workRoot, repo);
  const folder = dirname(path);
  if (existsSync(path)) return path;
  // Cloned next to its place and renamed when done, so a crash never leaves half a clone there.
  const partial = join(folder, 'clone.partial');
  await removeTree(partial);
  await mkdir(folder, { recursive: true });
  // Credentials in the URL would be in the process list and in the clone's config; a
  // credential helper provides them instead.
  if (withoutCredentials(url) !== url) {
    throw new Error(
      `The clone URL ${withoutCredentials(url)} must not carry credentials; use a credential helper`,
    );
  }
  const borrow = reference === undefined ? [] : ['--reference', reference];
  const args = ['clone', '--bare', '--filter=blob:none', ...borrow, '--', url, partial];
  const cloned = await git(folder, args, { timeoutMs: CLONE_TIMEOUT_MS });
  if (cloned.code !== 0) {
    await removeTree(partial);
    throw new Error(`git clone of ${withoutCredentials(url)} failed: ${gitFailure(cloned)}`);
  }
  // A bare clone fetches into nothing by default; into origin/* like any clone, so a fetch
  // never moves Foedrum's own branches.
  await must(git, partial, [
    'config',
    'remote.origin.fetch',
    '+refs/heads/*:refs/remotes/origin/*',
  ]);
  // Retried while Windows still holds a file the clone just wrote.
  await replaceFile(partial, path, options.rename === undefined ? {} : { rename: options.rename });
  return path;
};
