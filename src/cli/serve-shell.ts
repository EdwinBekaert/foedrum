// `foedrum serve`'s shell on the real machine: the lock, the store, the state branch,
// each repository's attempt worktrees (a local clone, or a managed clone made from GitHub), the
// claude runner, and the signals that stop it. git comes in, so its use is tested with a fake.

import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { headlessRunner } from '../brewers/interactive-runner.ts';
import { nodeFiles, textMeasureOf } from '../checks/text-comparison.ts';
import { lockDriver } from '../engine/driver-lock.ts';
import type { EventStore } from '../engine/event-store.ts';
import { openSqliteEventStore } from '../engine/sqlite-event-store.ts';
import { openStateBranch } from '../engine/state-branch-git.ts';
import {
  insideFolders,
  lentStores,
  type SandboxedChecksOptions,
  sandboxedChecks,
} from '../platform/check-sandbox.ts';
import { firstLineOf, messageOf } from '../platform/errors.ts';
import { type AwakeMechanism, awakeCommand, keepAwake } from '../platform/keep-awake.ts';
import { samePath } from '../platform/paths.ts';
import {
  type ExecProcess,
  execProcess,
  type ListenForSignal,
  stopOnSignals,
} from '../platform/processes.ts';
import { realPath } from '../platform/real-path.ts';
import { managedClonePath, ownGitDirsRoot, ownRemote } from '../workspace/attempt-worktrees.ts';
import {
  ensureManagedClone,
  openAttemptWorktrees,
  worktreeClonePath,
} from '../workspace/attempt-worktrees-git.ts';
import { openWorktreeMerge } from '../workspace/base-merge-git.ts';
import { openBranchPush } from '../workspace/branch-push-git.ts';
import { codeCheckout, fetchBehind } from '../workspace/checkout-behind.ts';
import { asked } from '../workspace/clone-git.ts';
import { committedIn } from '../workspace/committed-file.ts';
import type { Git } from '../workspace/git.ts';
import { openLearningWorktrees } from '../workspace/learning-worktrees-git.ts';
import { openCommitTree, openMergedTree, openMergeTree } from '../workspace/merge-tree-git.ts';
import { inWorktree } from '../workspace/worktree-git.ts';
import { createAgentChain } from './agent-chain.ts';
import { fetchPackageBehind, packageCommit } from './package-behind.ts';
import type { ServeShell } from './serve.ts';
import { repositoryIn, type ServeRepository, type ServeSetup } from './serve-config.ts';
import { fixSessionOf } from './serve-fix.ts';
import { reviewSessionOf } from './serve-review.ts';
import { setupFilesIn, watchSetupFiles } from './setup-files.ts';

export interface ServeShellOptions {
  /** The Brewery's checkout: the state branch's clone. */
  root: string;
  git: Git;
  out: (line: string) => void;
  /** Listens for a signal that stops serve; default `process.once`. */
  listen?: ListenForSignal;
  /** The command whose lines the state branch's own start with; default `serve`. */
  command?: string;
  /**
   * The sandbox check steps run in; default this machine's, through `execProcess`. A repository's
   * setup runs in the same sandbox with the network kept.
   */
  checks?: Partial<SandboxedChecksOptions>;
  /**
   * What builds a brewer's headless runner from claude's program and the process runners of its
   * setup and of its checks before its end; default `headlessRunner`.
   */
  headless?: typeof headlessRunner;
  /**
   * How this machine is kept awake while an attempt runs, and the process the helper watches;
   * absent, nothing holds it. The helper starts through `exec`, default `execProcess`.
   */
  keepAwake?: { mechanism: AwakeMechanism; pid: number; exec?: ExecProcess };
  /**
   * The checkout whose lag behind origin's main serve says, none when there is none; default the
   * checkout Foedrum's own code runs from (`codeCheckout`), never the Brewery's folder.
   */
  checkout?: () => string | undefined;
  /**
   * The URL of a module in the installed package whose commit file serve reads, and asks GitHub how
   * far main is past it; default the module of Foedrum's own code that reads it (`packageCommit`).
   */
  packageModule?: string;
  /** The process runner gh runs through, for GitHub; default `execProcess`. */
  gh?: ExecProcess;
  /**
   * The process runner the tasting comparison's script runs through, which needs the machine's
   * claude login and so is no sandbox; default `execProcess`.
   */
  comparison?: ExecProcess;
  /**
   * The process runner the notify command of .foedrum/local.jsonc runs through: the engineer's own
   * command, so no sandbox; default `execProcess`.
   */
  notify?: ExecProcess;
  /**
   * The process runner the claude of a pull request's review runs through, which reaches the API
   * and so is no sandbox: claude's own holds its commands; default `execProcess`.
   */
  review?: ExecProcess;
}

/** Where a process listens for signals: `process` itself. */
export interface SignalSource {
  on(name: NodeJS.Signals, handler: () => void): unknown;
  off(name: NodeJS.Signals, handler: () => void): unknown;
}

/** Listens for the stop signals while serve runs, until `stop`. */
export const listenWhileServing = (
  source: SignalSource,
): { listen: ListenForSignal; stop: () => void } => {
  // `on`, not `once`: a second Ctrl+C or a closed terminal while serve shuts down would
  // otherwise end the process before the driver stopped its runs.
  const listening: [NodeJS.Signals, () => void][] = [];
  return {
    listen: (name, handler) => {
      listening.push([name, handler]);
      source.on(name, handler);
    },
    stop: () => {
      for (const [name, handler] of listening.splice(0)) source.off(name, handler);
    },
  };
};

/** Waits `ms`, or less once `signal` aborts. */
const sleeps = (ms: number, signal: AbortSignal): Promise<void> =>
  sleep(ms, undefined, { signal }).catch(() => {});

export const serveShell = (setup: ServeSetup, options: ServeShellOptions): ServeShell => {
  const {
    root,
    git,
    out,
    listen,
    checks,
    keepAwake: awake,
    command = 'serve',
    checkout = () => codeCheckout(),
    comparison = execProcess,
    notify = execProcess,
    headless = headlessRunner,
    packageModule,
    gh = execProcess,
  } = options;
  const { workRoot } = setup;
  const code = checkout();
  // A check reads a clone's objects only through a worktree of Foedrum's own git directories, which
  // Foedrum alone writes, and those of the user's clone a managed one borrows by the configuration.
  const sandbox = {
    ...checks,
    borrowsFrom: insideFolders(
      setup.repositories.map(({ repo }) => ownGitDirsRoot(workRoot, repo)),
      realPath,
    ),
    lentTo: lentStores(
      setup.repositories.flatMap(({ repo, source, clone }) =>
        source === 'managed' && clone !== undefined
          ? [{ repository: managedClonePath(workRoot, repo), clone }]
          : [],
      ),
      realPath,
    ),
  };
  // A repository's setup installs, so its sandbox keeps the network.
  const setupExec = sandboxedChecks({ exec: execProcess, ...sandbox, network: true });
  // A check step's command lines and those before a brewer's end run in the same OS sandbox.
  const checksExec = sandboxedChecks({ exec: execProcess, ...sandbox });
  // claude's version and login are asked outside any sandbox, which would hide the login; `checks`
  // names the runner only for a test.
  const asks = checks?.exec ?? execProcess;
  // The log the sessions outside any recipe read, once the store is open.
  let store: EventStore | undefined;
  const choose = createAgentChain({
    setup,
    exec: asks,
    clock: () => new Date(),
    events: (after) => store?.eventsAfter(after) ?? [],
  });
  // The managed clone of a repository, made first when it is not there; a local clone of the user's
  // is its reference.
  const managedClone = ({ repo, clone }: Pick<ServeRepository, 'repo' | 'clone'>) =>
    ensureManagedClone({
      git,
      workRoot,
      repo,
      url: ownRemote(workRoot, repo).url,
      ...(clone === undefined ? {} : { reference: clone }),
    });
  // The worktrees and the push of a repository's learning branches, in the clone its attempt
  // worktrees use. A managed clone is made when its files are first read or its first branch opens, once (docs/design/engine/drivers.md).
  const learningOf = (
    repository: Pick<ServeRepository, 'repo' | 'source' | 'clone'>,
    base: string,
  ) => {
    const { repo, source } = repository;
    const clone = worktreeClonePath(workRoot, repository);
    const own = ownRemote(workRoot, repo);
    const ready = asked(async () => {
      if (source === 'managed') await managedClone(repository);
    });
    const { files, ...worktree } = openLearningWorktrees({ git, workRoot, repo, clone, base });
    return {
      files: async (signal?: AbortSignal) => {
        await ready(signal);
        return files(signal);
      },
      worktree: {
        ...worktree,
        open: async (branch: string, signal?: AbortSignal) => {
          await ready(signal);
          return worktree.open(branch, signal);
        },
      },
      push: openBranchPush({ git, clone, own }),
    };
  };
  const cloneOf = (repo: string): string => {
    const repository = repositoryIn(setup, repo);
    if (repository === undefined) throw new Error(`${repo} is no repository of this Brewery`);
    return worktreeClonePath(workRoot, repository);
  };
  const worktrees: ServeShell['worktrees'] = async (repository) => {
    const { repo, source } = repository;
    const own = ownRemote(workRoot, repo);
    if (source === 'local') {
      return openAttemptWorktrees({
        git,
        workRoot,
        repo,
        clone: worktreeClonePath(workRoot, repository),
        own,
      });
    }
    const managed = await managedClone(repository);
    return openAttemptWorktrees({ git, workRoot, repo, clone: managed, own });
  };
  // A brewer attempt's setup runs before claude, in the setup's sandbox, and its checks before
  // its end in the checks'.
  const runner: ServeShell['runner'] = (claude, plan) =>
    headless(claude, setupExec, checksExec)(plan);
  const platform = checks?.platform ?? process.platform;
  return {
    out,
    // Ctrl+C, a kill, a closed terminal, Ctrl+Break: each stops the runs through the driver, whose
    // brewers lead process groups of their own that a terminal's signal does not reach.
    signal: stopOnSignals(listen),
    clock: () => new Date(),
    wait: sleeps,
    timer: sleeps,
    lock: lockDriver,
    // A default is Foedrum's own, on github.com whatever the Brewery's host.
    committed: async (place, path) => {
      const [folder, host] =
        place === 'brewery' ? [root, setup.github.hostname] : [code, 'github.com'];
      return folder === undefined ? undefined : committedIn(git, folder, host, path);
    },
    settings: {
      read: () => setupFilesIn(root),
      watch: (changed) => watchSetupFiles(root, changed),
    },
    // In the checkout Foedrum's code runs from, not the Brewery's folder, whose origin is the Brewery's
    // repository. An installed package has no checkout, and asks GitHub for its own commit.
    behind: async (stop, store) => {
      const at = checkout();
      if (at !== undefined || store === undefined) return fetchBehind(git, at, stop);
      try {
        const commit = packageCommit(packageModule);
        return await fetchPackageBehind({ exec: gh, commit, store, signal: stop });
      } catch (error) {
        return `could not read the commit of this installed package: ${firstLineOf(messageOf(error))}`;
      }
    },
    openStore: (path) => {
      mkdirSync(dirname(path), { recursive: true });
      store = openSqliteEventStore(path);
      return store;
    },
    stateBranch: (store, say) =>
      openStateBranch({
        store,
        git,
        clone: root,
        worktree: setup.stateWorktree,
        out: say ?? ((line) => out(`foedrum ${command}: ${line}`)),
        // A local repository whose clone is the Brewery's checkout deletes refs there outside the
        // writer lock, so its packed-refs.lock is never stale for certain. Compared by
        // real path, so a link or another spelling of the checkout counts too.
        sharedWithTarget: setup.repositories.some(
          ({ source, clone }) =>
            source === 'local' &&
            clone !== undefined &&
            samePath(realPath(resolve(clone)), realPath(resolve(root))),
        ),
      }),
    worktrees,
    // From the objects of the clone the worktrees are added to.
    push: (repository) =>
      openBranchPush({
        git,
        clone: worktreeClonePath(workRoot, repository),
        own: ownRemote(workRoot, repository.repo),
      }),
    // The Brewery's clone is a managed one beside the target clones, and its base is main.
    learning: {
      brewery: () => ({
        base: 'main',
        ...learningOf({ repo: setup.brewery, source: 'managed' }, 'origin/main'),
      }),
      repository: (repository) => learningOf(repository, repository.base),
    },
    // In a git directory of its own with the clone's objects, as the base fetch.
    mergeTree: (repository) =>
      openMergeTree({
        git,
        clone: worktreeClonePath(workRoot, repository),
        own: ownRemote(workRoot, repository.repo),
      }),
    // A worktree of the merged tree from such a directory, for the checks on it.
    mergedTree: (repository) =>
      openMergedTree({
        git,
        clone: worktreeClonePath(workRoot, repository),
        own: ownRemote(workRoot, repository.repo),
      }),
    // A scratch worktree of a commit from such a directory, for Brett's mutants.
    commitTree: (repository) =>
      openCommitTree({
        git,
        clone: worktreeClonePath(workRoot, repository),
        own: ownRemote(workRoot, repository.repo),
      }),
    // In the worktree of the check attempt, git as the engine's calls in the clone.
    merge: (repository) =>
      openWorktreeMerge({ git, clone: worktreeClonePath(workRoot, repository) }),
    runner,
    exec: checksExec,
    asks,
    setup: setupExec,
    reviewSession: reviewSessionOf({
      setup,
      git,
      exec: options.review ?? execProcess,
      setupExec,
      platform,
      choose,
    }),
    fixSession: fixSessionOf({ setup, git, platform, worktrees, runner, choose }),
    gh,
    git,
    notify,
    // The script of the checkout runs on the machine's own claude login, so its process is no
    // sandboxed check.
    ...(code === undefined
      ? {}
      : {
          textMeasure: textMeasureOf({
            exec: comparison,
            gitOf: (repo) => inWorktree({ git, clone: cloneOf(repo) }),
            checkout: code,
            files: nodeFiles,
          }),
        }),
    // The helper watches Foedrum's process, so a killed Foedrum lets the hold go.
    ...(awake === undefined
      ? {}
      : {
          awake: keepAwake({
            command: setup.keepAwake ? awakeCommand(awake.mechanism, awake.pid) : undefined,
            exec: awake.exec ?? execProcess,
            cwd: root,
          }),
        }),
  };
};
