// `foedrum serve`'s shell on the real machine (ADR 0063): the lock, the store, the state branch,
// each repository's attempt worktrees (a local clone, or a managed clone made from GitHub), the
// claude runner, and the signals that stop it. git comes in, so its use is tested with a fake.

import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { claudeBrewerRunner } from '../brewers/claude-runner.ts';
import { lockDriver } from '../engine/driver-lock.ts';
import { openSqliteEventStore } from '../engine/sqlite-event-store.ts';
import { openStateBranch } from '../engine/state-branch-git.ts';
import {
  insideFolders,
  type SandboxedChecksOptions,
  sandboxedChecks,
} from '../platform/check-sandbox.ts';
import { type AwakeMechanism, awakeCommand, keepAwake } from '../platform/keep-awake.ts';
import { samePath } from '../platform/paths.ts';
import {
  type ExecProcess,
  execProcess,
  type ListenForSignal,
  stopOnSignals,
} from '../platform/processes.ts';
import { realPath } from '../platform/real-path.ts';
import { ownGitDirsRoot, ownRemote } from '../workspace/attempt-worktrees.ts';
import {
  ensureManagedClone,
  openAttemptWorktrees,
  worktreeClonePath,
} from '../workspace/attempt-worktrees-git.ts';
import { openWorktreeMerge } from '../workspace/base-merge-git.ts';
import { openBranchPush } from '../workspace/branch-push-git.ts';
import { codeCheckout, fetchBehind } from '../workspace/checkout-behind.ts';
import type { Git } from '../workspace/git.ts';
import { openCommitTree, openMergedTree, openMergeTree } from '../workspace/merge-tree-git.ts';
import type { ServeShell } from './serve.ts';
import type { ServeSetup } from './serve-config.ts';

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
   * The sandbox check steps run in; default this machine's, through `execProcess` (ADR 0076). A
   * repository's setup runs in the same sandbox with the network kept (ADR 0158).
   */
  checks?: Partial<SandboxedChecksOptions>;
  /**
   * How this machine is kept awake while an attempt runs, and the process the helper watches
   * (ADR 0195); absent, nothing holds it. The helper starts through `exec`, default `execProcess`.
   */
  keepAwake?: { mechanism: AwakeMechanism; pid: number; exec?: ExecProcess };
  /**
   * The checkout whose lag behind origin's main serve says, none when there is none; default the
   * checkout Foedrum's own code runs from (`codeCheckout`), never the Brewery's folder.
   */
  checkout?: () => string | undefined;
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
  } = options;
  const { workRoot } = setup;
  // A check reads the clone's objects only through a worktree of Foedrum's own git directories,
  // which Foedrum alone writes (ADR 0203).
  const sandbox = {
    ...checks,
    borrowsFrom: insideFolders(
      setup.repositories.map(({ repo }) => ownGitDirsRoot(workRoot, repo)),
      realPath,
    ),
  };
  // A repository's setup installs, so its sandbox keeps the network (ADR 0158).
  const setupExec = sandboxedChecks({ exec: execProcess, ...sandbox, network: true });
  // A check's command line runs in the OS sandbox (ADR 0076), a check step's and those before a
  // brewer's end alike (ADR 0381).
  const checksExec = sandboxedChecks({ exec: execProcess, ...sandbox });
  return {
    out,
    // Ctrl+C, a kill, a closed terminal, Ctrl+Break: each stops the runs through the driver, whose
    // brewers lead process groups of their own that a terminal's signal does not reach.
    signal: stopOnSignals(listen),
    clock: () => new Date(),
    wait: (ms, signal) => sleep(ms, undefined, { signal }).catch(() => {}),
    lock: lockDriver,
    // In the checkout Foedrum's code runs from, not the Brewery's folder, whose origin is the Brewery's
    // repository (ADR 1376).
    behind: (stop) => fetchBehind(git, checkout(), stop),
    openStore: (path) => {
      mkdirSync(dirname(path), { recursive: true });
      return openSqliteEventStore(path);
    },
    stateBranch: (store) =>
      openStateBranch({
        store,
        git,
        clone: root,
        worktree: setup.stateWorktree,
        out: (line) => out(`foedrum ${command}: ${line}`),
        // A local repository whose clone is the Brewery's checkout deletes refs there outside the
        // writer lock, so its packed-refs.lock is never stale for certain (ADR 0351). Compared by
        // real path, so a link or another spelling of the checkout counts too.
        sharedWithTarget: setup.repositories.some(
          ({ source, clone }) =>
            source === 'local' &&
            clone !== undefined &&
            samePath(realPath(resolve(clone)), realPath(resolve(root))),
        ),
      }),
    worktrees: async (repository) => {
      const { repo, source, clone } = repository;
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
      const managed = await ensureManagedClone({
        git,
        workRoot,
        repo,
        url: own.url,
        ...(clone === undefined ? {} : { reference: clone }),
      });
      return openAttemptWorktrees({ git, workRoot, repo, clone: managed, own });
    },
    // From the objects of the clone the worktrees are added to.
    push: (repository) =>
      openBranchPush({
        git,
        clone: worktreeClonePath(workRoot, repository),
        own: ownRemote(workRoot, repository.repo),
      }),
    // In a git directory of its own with the clone's objects, as the base fetch (ADR 0198).
    mergeTree: (repository) =>
      openMergeTree({
        git,
        clone: worktreeClonePath(workRoot, repository),
        own: ownRemote(workRoot, repository.repo),
      }),
    // A worktree of the merged tree from such a directory, for the checks on it (ADR 0203).
    mergedTree: (repository) =>
      openMergedTree({
        git,
        clone: worktreeClonePath(workRoot, repository),
        own: ownRemote(workRoot, repository.repo),
      }),
    // A scratch worktree of a commit from such a directory, for Brett's mutants (ADR 0313).
    commitTree: (repository) =>
      openCommitTree({
        git,
        clone: worktreeClonePath(workRoot, repository),
        own: ownRemote(workRoot, repository.repo),
      }),
    // In the worktree of the check attempt, git as the engine's calls in the clone (ADR 0137).
    merge: (repository) =>
      openWorktreeMerge({ git, clone: worktreeClonePath(workRoot, repository) }),
    // A brewer attempt's setup runs before claude, in the setup's sandbox (ADR 0163), and its
    // checks before its end in the checks' (ADR 0381).
    runner: (claude, plan) =>
      claudeBrewerRunner({ claude, plan, setup: setupExec, checks: checksExec }),
    exec: checksExec,
    setup: setupExec,
    gh: execProcess,
    git,
    // The helper watches Foedrum's process, so a killed Foedrum lets the hold go (ADR 0195).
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
