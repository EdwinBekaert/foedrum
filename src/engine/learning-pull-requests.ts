// The writeLearnings action as the driver runs it: the accepted changes of a learning list
// (learning-changes.ts) are written to a worktree of each destination at its base, the repository's
// afterRules run over them, and the result is committed, pushed and opened as one pull request, each
// step a ledger effect found by its key, so a kill between them never pushes twice or opens two pull
// requests (I4).

import { win32 } from 'node:path';
import { tailOf, withoutSecrets } from '../checks/gravity.ts';
import { runAfterRules } from '../checks/setup.ts';
import { messageOf } from '../platform/errors.ts';
import type { ExecProcess, ExecResult } from '../platform/processes.ts';
import type { RepositorySetup } from '../schemas/brewery-config.ts';
import { PullRequestUrl } from '../schemas/events.ts';
import type { AttemptEffectKey } from '../schemas/store.ts';
import { CommitSha, MAX_REFUSED, PushResult } from '../schemas/store.ts';
import { remoteBranch } from '../workspace/attempt-worktrees.ts';
import type { AttemptRef } from './attempt-key.ts';
import type { Env } from './brewer-env.ts';
import type { Ending } from './decide.ts';
import type { DriverActions } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { EffectTarget } from './effects.ts';
import type { State } from './fold.ts';
import type { ChangedFile, LearningChanges, RepositoryChange } from './learning-changes.ts';
import { bottleBranch } from './pull-request.ts';
import type { BranchPush, PullRequestHost } from './pull-request-actions.ts';

/** The worktrees of one destination's clone, each at the tip of the destination's base. */
export interface LearningWorktree {
  /**
   * The worktree of the branch `branch`, by its path: at the tip the remote already holds for the
   * branch, else made at the tip of the base, so a retried attempt commits what the first pushed
   * and not a second commit of the same files. The same path for a branch whose worktree is there
   * already.
   */
  open(branch: string, signal?: AbortSignal): Promise<string>;
  /** Writes `files` into the worktree at `path`, making their folders. */
  write(path: string, files: readonly ChangedFile[], signal?: AbortSignal): Promise<void>;
  /**
   * The text of the file `file`, a path with `/` inside the worktree at `path`, or `undefined` when
   * the worktree holds none; a path that leaves the worktree or runs through a link is refused.
   * With `keep` the caller goes on to write, so a worktree shared by callers stays this one's.
   */
  read(
    path: string,
    file: string,
    signal?: AbortSignal,
    keep?: boolean,
  ): Promise<string | undefined>;
  /**
   * Commits every change in the worktree at `path`, the files written and the files afterRules made,
   * with `message`; the commit's full sha, or the one the branch is at when nothing changed.
   */
  commit(path: string, message: string, signal?: AbortSignal): Promise<string>;
}

/** A repository, or the Brewery, a learning change is written to. */
export interface LearningDestination {
  /** `owner/name`: where the branch is pushed and the pull request opened. */
  repo: string;
  /** The branch the pull request goes into, as the remote names it (`main`). */
  base: string;
  worktree: LearningWorktree;
  push: BranchPush;
  /**
   * The repository's setup, which installs what afterRules needs: it runs in the new worktree before
   * the files are written, and only where there is an afterRules.
   */
  setup?: RepositorySetup;
  /** The command line that runs in the worktree after the files are written; none runs without it. */
  afterRules?: RepositorySetup;
}

/** The files the destinations hold at their bases, read before an attempt is planned over them. */
export interface LearningBases {
  /** Whether `ref` is planned over files this process has not read yet. */
  unread: (state: State, ref: AttemptRef) => boolean;
  /** Reads them for `ref`, after which they are no longer unread. */
  read: (ref: AttemptRef, signal?: AbortSignal) => Promise<void>;
}

export interface LearningPullRequestsOptions {
  /** The Brewery as a destination: the change `repo: 'brewery'` goes here. */
  brewery: LearningDestination;
  /** The target repositories, which a change names by their `owner/name`. */
  repositories: readonly LearningDestination[];
  host: PullRequestHost;
  /** What starts a setup and afterRules; a fake one in unit tests. */
  exec: ExecProcess;
  platform: NodeJS.Platform;
  /** The environment a setup and afterRules run in. */
  env: Env;
  now: () => Date;
  /** The changes the answered list of the attempt `ref`'s batch makes, over the bases it reads. */
  plan: (state: State, ref: AttemptRef) => LearningChanges;
  /** What `plan` reads first; absent where it needs nothing read. */
  bases?: LearningBases;
}

/** One destination's change, and the branch it is pushed to. */
interface Job {
  destination: LearningDestination;
  change: RepositoryChange;
  branch: string;
}

/** What one of the action's effects does, as `due` worked it out. */
type LearningEffect =
  | { kind: 'bases'; ref: AttemptRef; read: LearningBases['read'] }
  | { kind: 'commit'; job: Job; deadlineAt: string }
  | { kind: 'push'; job: Job; commit: string }
  | { kind: 'open'; job: Job; commit: string };

type Plan =
  | { kind: 'run'; jobs: Job[]; deadlineAt: string; leftOut: LearningChanges['leftOut'] }
  | { kind: 'unread'; read: LearningBases['read'] }
  | { kind: 'fail'; reason: string };

const COMMIT_MESSAGE = 'Write the learnings a person accepted';

/** The `count`th read of the bases for `ref`. */
const basesKey = (ref: AttemptRef, count: number): AttemptEffectKey => ({
  ...ref,
  effect: `bases:${count}`,
});

/** The findings the blocked summary names; it counts the rest. */
const NAMED_FINDINGS = 3;

// A path is written into a worktree whose commit is pushed, so it may not leave the worktree or
// reach git's own files. Windows reads `.git` with trailing dots or spaces, as its short name
// `git~1`, and as a stream name after a colon, so any colon is refused with them.
const GIT_FOLDER = /^(?:\.git|git~\d+)[. ]*$/i;

export const leavesWorktree = (path: string): boolean =>
  path === '' ||
  path.includes('\0') ||
  path.includes(':') ||
  win32.isAbsolute(path) ||
  path.split(/[\\/]/).some((part) => part === '..' || GIT_FOLDER.test(part));

// A path is a model's text, and goes into a reason that is read line by line.
const LINE_BREAKS = new RegExp(`[\\p{Cc}${String.fromCodePoint(0x2028, 0x2029)}]`, 'gu');
export const shown = (path: string): string => path.replace(LINE_BREAKS, '?');

const keyOf = (ref: AttemptRef, stage: string, repo: string): AttemptEffectKey => ({
  ...ref,
  effect: `${stage}:${repo}`,
});

/** Throws unless `end`, of the command line `what`, is a clean exit, with the end of what it printed. */
const mustPass = (what: string, end: ExecResult): void => {
  if (end.exitCode === 0) return;
  const how =
    end.killed === undefined
      ? `ended with ${end.signal === undefined ? `exit code ${end.exitCode}` : `signal ${end.signal}`}`
      : `was killed (${end.killed})`;
  // It runs code of the repository's, so what it prints is untrusted.
  const printed = tailOf(withoutSecrets(end.output)).trim();
  throw new Error(
    `${what} ${how}, so nothing was committed${printed === '' ? '' : `; it printed:\n${printed}`}`,
  );
};

/** The writeLearnings action's effects and ending, for the driver. */
export const learningPullRequestActions = (options: LearningPullRequestsOptions): DriverActions => {
  const { brewery, repositories, host, exec, platform, env, now, bases } = options;

  /** Every change checked before any is written: a refused one refuses them all. */
  const plan = (state: State, ref: AttemptRef): Plan => {
    try {
      const { batchId, stepId, attempt } = ref;
      const deadlineAt = state.batches
        .get(batchId)
        ?.steps.get(stepId)
        ?.attempts.get(attempt)?.deadlineAt;
      if (deadlineAt === undefined) throw new Error(`no attempt ${attempt} of step ${stepId}`);
      if (bases?.unread(state, ref) === true) return { kind: 'unread', read: bases.read };
      const { changes, leftOut } = options.plan(state, ref);
      const jobs = changes.map((change): Job => {
        const destination =
          change.repo === 'brewery'
            ? brewery
            : repositories.find(({ repo }) => repo === change.repo);
        if (destination === undefined) {
          throw new Error(
            `the Brewery lists no destination for the repository ${shown(change.repo)}`,
          );
        }
        const left = change.files.find(({ path }) => leavesWorktree(path));
        if (left !== undefined) {
          throw new Error(
            `the change for ${destination.repo} holds the file "${shown(left.path)}", which leaves the worktree or reaches git's own files`,
          );
        }
        return {
          destination,
          change,
          branch: remoteBranch(brewery.repo, bottleBranch(batchId, destination.repo)),
        };
      });
      return { kind: 'run', jobs, deadlineAt, leftOut };
    } catch (error) {
      return { kind: 'fail', reason: messageOf(error) };
    }
  };

  // The effect behind each key `due` gave; the driver asks `due` before it applies a key.
  const effects = new Map<string, LearningEffect>();
  const effectOf = (key: string): LearningEffect => {
    const effect = effects.get(key);
    if (effect === undefined) throw new Error(`No learning effect ${key} is due`);
    return effect;
  };

  const targetOf = (effect: LearningEffect): EffectTarget => {
    switch (effect.kind) {
      case 'bases':
        return {
          find: async () => undefined,
          // The files stay in memory: the ledger only holds that they were read.
          apply: async (_key, signal) => {
            await effect.read(effect.ref, signal);
            return 'read';
          },
        };
      case 'commit': {
        const { job, deadlineAt } = effect;
        const { destination, change, branch } = job;
        const { worktree, setup, afterRules } = destination;
        return {
          // Nothing of a commit is found: its worktree holds it, and the push finds the branch.
          find: async () => undefined,
          apply: async (_key, signal) => {
            const path = await worktree.open(branch, signal);
            const run = {
              platform,
              cwd: path,
              env,
              deadlineAt,
              now,
              signal: signal ?? new AbortController().signal,
            };
            if (setup !== undefined && afterRules !== undefined) {
              mustPass(`setup of ${destination.repo}`, await runAfterRules(exec, setup, run));
            }
            await worktree.write(path, change.files, signal);
            if (afterRules !== undefined) {
              const end = await runAfterRules(exec, afterRules, run);
              mustPass(`afterRules of ${destination.repo}`, end);
            }
            return worktree.commit(path, COMMIT_MESSAGE, signal);
          },
        };
      }
      case 'push': {
        const { job, commit } = effect;
        const { push, base } = job.destination;
        const result: PushResult = { branch: job.branch, commit, from: commit };
        return {
          // Nothing to push when the base holds the commit, which the code host would refuse a pull
          // request for; else pushed by a run before that was killed before it recorded the push.
          find: async (_key, signal) => {
            if (await push.isAncestor(commit, await push.baseTip(base, signal), signal)) {
              return { result: { ...result, empty: true } };
            }
            return (await push.remoteTip(job.branch, signal)) === commit ? { result } : undefined;
          },
          // Nothing leaves the machine before the scan of the commit, never by force.
          apply: async (_key, signal): Promise<PushResult> => {
            const found = await push.secretScan(await push.baseTip(base, signal), commit, signal);
            if (found.length > 0) return { ...result, refused: found.slice(0, MAX_REFUSED) };
            const answer = await push.push(commit, job.branch, signal);
            return answer === undefined ? result : { ...result, rejected: answer.rejected };
          },
        };
      }
      case 'open': {
        const { job, commit } = effect;
        const { repo, base } = job.destination;
        return {
          // An open pull request, or one that ended at the commit pushed: a closed one of an
          // earlier run of the same branch name is never this run's own.
          find: async (_key, signal) => {
            const listed = await host.find(repo, job.branch, signal);
            const found = listed.find((each) => each.open || each.commit === commit);
            return found === undefined ? undefined : { result: PullRequestUrl.parse(found.url) };
          },
          apply: async (_key, signal) =>
            PullRequestUrl.parse(
              await host.open(
                repo,
                {
                  head: job.branch,
                  base,
                  title: `Learnings accepted for ${repo}`,
                  body: job.change.body,
                },
                signal,
              ),
            ),
        };
      }
    }
  };

  return {
    due: (state, ref) => {
      const planned = plan(state, ref);
      if (planned.kind === 'fail') return [];
      if (planned.kind === 'unread') {
        // A read the ledger holds was another process's, whose memory is gone: this one's is new.
        let count = 1;
        while (state.effects.has(effectKey.encode(basesKey(ref, count)))) count++;
        const key = basesKey(ref, count);
        effects.set(effectKey.encode(key), { kind: 'bases', ref, read: planned.read });
        return [key];
      }
      return planned.jobs.flatMap((job) => {
        const { repo } = job.destination;
        const commitKey = keyOf(ref, 'commit', repo);
        effects.set(effectKey.encode(commitKey), {
          kind: 'commit',
          job,
          deadlineAt: planned.deadlineAt,
        });
        // Each effect is due once the one before it is recorded, and the push's only when it went.
        const commit = CommitSha.safeParse(state.effects.get(effectKey.encode(commitKey)));
        if (!commit.success) return [commitKey];
        const pushKey = keyOf(ref, 'push', repo);
        effects.set(effectKey.encode(pushKey), { kind: 'push', job, commit: commit.data });
        const pushed = PushResult.safeParse(state.effects.get(effectKey.encode(pushKey)));
        if (
          !pushed.success ||
          pushed.data.refused !== undefined ||
          pushed.data.rejected !== undefined ||
          pushed.data.empty === true
        ) {
          return [commitKey, pushKey];
        }
        const openKey = keyOf(ref, 'pull_request', repo);
        effects.set(effectKey.encode(openKey), { kind: 'open', job, commit: commit.data });
        return [commitKey, pushKey, openKey];
      });
    },
    target: {
      find: async (key, signal) => targetOf(effectOf(key)).find(key, signal),
      apply: async (key, signal) => targetOf(effectOf(key)).apply(key, signal),
    },
    ending: (state, ref): Ending => {
      const planned = plan(state, ref);
      if (planned.kind === 'fail') {
        return { kind: 'failed', retryable: false, reason: planned.reason };
      }
      if (planned.kind === 'unread') {
        return { kind: 'failed', retryable: true, reason: 'the files at the bases were not read' };
      }
      const pullRequests: string[] = [];
      for (const { destination } of planned.jobs) {
        const { repo } = destination;
        const pushed = PushResult.safeParse(
          state.effects.get(effectKey.encode(keyOf(ref, 'push', repo))),
        );
        const why = pushed.success ? pushed.data : undefined;
        if (why?.refused !== undefined) {
          const named = why.refused
            .slice(0, NAMED_FINDINGS)
            .map(({ kind, place }) => `${kind} in ${place}`);
          const more = why.refused.length - named.length;
          return {
            kind: 'blocked',
            blockerKind: 'environment',
            summary: `the push for ${repo} stopped before anything left the machine: its commit holds what looks like a secret, or what the scan cannot read: ${[
              ...named,
              ...(more > 0 ? [`and ${more} more`] : []),
            ].join('; ')}`,
          };
        }
        if (why?.rejected !== undefined) {
          return {
            kind: 'blocked',
            blockerKind: 'environment',
            summary: `the push for ${repo} to ${why.branch} was refused by the remote, so nothing was pushed: ${why.rejected}`,
          };
        }
        if (why?.empty === true) continue;
        const url = state.effects.get(effectKey.encode(keyOf(ref, 'pull_request', repo)));
        if (typeof url !== 'string') {
          return {
            kind: 'failed',
            retryable: true,
            reason: `the ledger has no pull request for ${repo}`,
          };
        }
        pullRequests.push(url);
      }
      const { leftOut } = planned;
      const output = { pullRequests, ...(leftOut.length === 0 ? {} : { leftOut }) };
      return { kind: 'succeeded', output };
    },
  };
};
