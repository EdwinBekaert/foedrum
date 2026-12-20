// The writeLearnings action as the driver runs it: the accepted changes of a learning list
// (learning-changes.ts) are written to a worktree of each destination at its base, the repository's
// afterRules run over them, and the result is committed, pushed and opened as one pull request, each
// step a ledger effect found by its key, so a kill between them never pushes twice or opens two pull
// requests (I4).

import { win32 } from 'node:path';
import { runAfterRules } from '../checks/setup.ts';
import { messageOf } from '../platform/errors.ts';
import type { ExecProcess } from '../platform/processes.ts';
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
  /** The command line that runs in the worktree after the files are written; none runs without it. */
  afterRules?: RepositorySetup;
}

export interface LearningPullRequestsOptions {
  /** The Brewery as a destination: the change `repo: 'brewery'` goes here. */
  brewery: LearningDestination;
  /** The target repositories, which a change names by their `owner/name`. */
  repositories: readonly LearningDestination[];
  host: PullRequestHost;
  /** What starts afterRules; a fake one in unit tests. */
  exec: ExecProcess;
  platform: NodeJS.Platform;
  /** The environment afterRules runs in. */
  env: Env;
  now: () => Date;
  /** The changes the answered list of the attempt `ref`'s batch makes, over the bases it reads. */
  plan: (state: State, ref: AttemptRef) => LearningChanges;
}

/** One destination's change, and the branch it is pushed to. */
interface Job {
  destination: LearningDestination;
  change: RepositoryChange;
  branch: string;
}

/** What one of the action's effects does, as `due` worked it out. */
type LearningEffect =
  | { kind: 'commit'; job: Job; deadlineAt: string }
  | { kind: 'push'; job: Job; commit: string }
  | { kind: 'open'; job: Job; commit: string };

type Plan = { kind: 'run'; jobs: Job[]; deadlineAt: string } | { kind: 'fail'; reason: string };

const COMMIT_MESSAGE = 'Write the learnings a person accepted';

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

/** The writeLearnings action's effects and ending, for the driver. */
export const learningPullRequestActions = (options: LearningPullRequestsOptions): DriverActions => {
  const { brewery, repositories, host, exec, platform, env, now } = options;

  /** Every change checked before any is written: a refused one refuses them all. */
  const plan = (state: State, ref: AttemptRef): Plan => {
    try {
      const { batchId, stepId, attempt } = ref;
      const deadlineAt = state.batches
        .get(batchId)
        ?.steps.get(stepId)
        ?.attempts.get(attempt)?.deadlineAt;
      if (deadlineAt === undefined) throw new Error(`no attempt ${attempt} of step ${stepId}`);
      const jobs = options.plan(state, ref).changes.map((change): Job => {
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
      return { kind: 'run', jobs, deadlineAt };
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
      case 'commit': {
        const { job, deadlineAt } = effect;
        const { destination, change, branch } = job;
        const { worktree, afterRules } = destination;
        return {
          // Nothing of a commit is found: its worktree holds it, and the push finds the branch.
          find: async () => undefined,
          apply: async (_key, signal) => {
            const path = await worktree.open(branch, signal);
            await worktree.write(path, change.files, signal);
            if (afterRules !== undefined) {
              const end = await runAfterRules(exec, afterRules, {
                platform,
                cwd: path,
                env,
                deadlineAt,
                now,
                signal: signal ?? new AbortController().signal,
              });
              if (end.exitCode !== 0) {
                throw new Error(
                  `afterRules of ${destination.repo} ended with exit code ${end.exitCode}, so nothing was committed`,
                );
              }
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
      return { kind: 'succeeded', output: { pullRequests } };
    },
  };
};
