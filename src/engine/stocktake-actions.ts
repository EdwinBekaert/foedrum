// The report action of the stocktake recipe as the driver runs it: the findings file is committed
// to the Brewery's branch `foedrum/audits/stocktake` and pushed, and the report is commented on the Brewery
// issue, each a ledger effect found by its key, so a kill between them never pushes or comments
// twice (I4). Where the shell gives no clone of the Brewery the comment alone is made, and says the
// findings file is not written. Nothing is written to the repository the stocktake read.

import type { IsCommit } from '../formats/secrets.ts';
import { messageOf } from '../platform/errors.ts';
import { CommitSha, MAX_REFUSED, PushResult } from '../schemas/store.ts';
import type { AttemptRef } from './attempt-key.ts';
import {
  commentId,
  effectMarker,
  type IssueMarks,
  type MarkedComment,
  markedComment,
} from './claim-effects.ts';
import type { Ending } from './decide.ts';
import type { DriverActions } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { EffectTarget } from './effects.ts';
import type { State } from './fold.ts';
import type { ChangedFile } from './learning-changes.ts';
import type { LearningWorktree } from './learning-pull-requests.ts';
import type { BranchPush } from './pull-request-actions.ts';
import {
  AUDITS_BRANCH,
  type StocktakePlan,
  type StocktakeReport,
  sharedFindingsText,
  shortCommit,
  stocktakeReport,
} from './stocktake.ts';

/** The Brewery's clone as the findings file is committed in it. */
interface Audits {
  worktree: LearningWorktree;
  push: BranchPush;
  base: string;
}

export interface StocktakeActionsOptions {
  /**
   * The Brewery's clone: a worktree of its branch `foedrum/audits/stocktake`, the push to its remote
   * and the base branch the push's scan starts from while that branch is not on the remote. Without
   * it the findings file is not written.
   */
  audits: Audits | undefined;
  marks: Pick<IssueMarks, 'findComment' | 'comment'>;
  /** The Brewery repository, `owner/name`: where the report is commented. */
  brewery: string;
  isCommit: IsCommit;
  /** What the report says, read from the batch's recorded steps; it throws when they cannot be read. */
  plan: (state: State, ref: AttemptRef) => StocktakePlan;
}

type Stage = 'commit' | 'push' | 'comment';

/** What one effect does, as `due` worked it out. */
type Effect = { plan: StocktakePlan; report: StocktakeReport } & (
  | { stage: 'comment' }
  | { stage: 'commit'; audits: Audits }
  /** `commit` is the commit of the findings file. */
  | { stage: 'push'; audits: Audits; commit: string }
);

/** The findings the blocked summary names; it counts the rest. */
const NAMED_FINDINGS = 3;

/** The commit of `file` to the Brewery's `branch`. */
export const fileCommit = (
  worktree: LearningWorktree,
  branch: string,
  file: ChangedFile,
  message: string,
): EffectTarget => ({
  // Nothing of a commit is found: its worktree holds it, and the push finds the branch.
  find: async () => undefined,
  apply: async (_key, signal) => {
    const path = await worktree.open(branch, signal);
    await worktree.write(path, [file], signal);
    return worktree.commit(path, message, signal);
  },
});

/** A comment on the issue `issue` of `repo`, found again by the effect's key. */
export const keyedComment = (
  marks: Pick<IssueMarks, 'findComment' | 'comment'>,
  repo: string,
  issue: number,
  body: (key: string) => MarkedComment,
): EffectTarget => ({
  find: async (key, signal) => {
    const id = await marks.findComment(repo, issue, effectMarker(key), signal);
    return id === undefined ? undefined : { result: commentId(id) };
  },
  apply: async (key, signal) => commentId(await marks.comment(repo, issue, body(key), signal)),
});

/** The push of `commit` to the Brewery's `branch`, scanned first. */
export const scannedPush = (
  push: BranchPush,
  branch: string,
  base: string,
  commit: string,
): EffectTarget => {
  const result: PushResult = { branch, commit, from: commit };
  return {
    // Pushed by a run that was killed before it recorded the push.
    find: async (_key, signal) =>
      (await push.remoteTip(branch, signal)) === commit ? { result } : undefined,
    // Nothing leaves the machine before the scan of all the push sends, never by force: what
    // the remote lacks, which includes a commit an earlier refused push left in the worktree.
    apply: async (_key, signal): Promise<PushResult> => {
      const from = (await push.remoteTip(branch, signal)) ?? (await push.baseTip(base, signal));
      const found = await push.secretScan(from, commit, signal);
      if (found.length > 0) return { ...result, refused: found.slice(0, MAX_REFUSED) };
      const answer = await push.push(commit, branch, signal);
      return answer === undefined ? result : { ...result, rejected: answer.rejected };
    },
  };
};

/** How an action ends whose push to `branch` did not go; `undefined` when it did. */
export const pushStopped = (branch: string, answer: PushResult | undefined): Ending | undefined => {
  if (answer?.refused !== undefined) {
    const named = answer.refused
      .slice(0, NAMED_FINDINGS)
      .map(({ kind, place }) => `${kind} in ${place}`);
    const more = answer.refused.length - named.length;
    const list = [...named, ...(more > 0 ? [`and ${more} more`] : [])].join('; ');
    return {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `the push to ${branch} stopped before anything left the machine: its commit holds what looks like a secret, or what the scan cannot read: ${list}`,
    };
  }
  if (answer?.rejected !== undefined) {
    return {
      kind: 'blocked',
      blockerKind: 'environment',
      summary: `the push to ${branch} was refused by the remote, so nothing was pushed: ${answer.rejected}`,
    };
  }
  return undefined;
};

/** The effects of this action are named `stocktake.<stage>`, which routes them to it. */
export const STOCKTAKE_EFFECT = /^stocktake\./;

const keyOf = (ref: AttemptRef, stage: Stage) => ({ ...ref, effect: `stocktake.${stage}` });

const notDue = (key: string): Error => new Error(`No stocktake effect ${key} is due`);

/** The report action's effects and ending, for the driver. */
export const stocktakeActions = (options: StocktakeActionsOptions): DriverActions => {
  const { audits, marks, brewery, isCommit } = options;

  /** What the report says, or why the batch's steps cannot be read. */
  const read = (
    state: State,
    ref: AttemptRef,
  ): { plan: StocktakePlan; report: StocktakeReport } | { reason: string } => {
    try {
      const plan = options.plan(state, ref);
      return { plan, report: stocktakeReport({ ...plan, isCommit }, audits !== undefined) };
    } catch (error) {
      return { reason: messageOf(error) };
    }
  };

  // The effect behind each key `due` gave; the driver asks `due` before it applies a key.
  const effects = new Map<string, Effect>();
  const effectOf = (key: string): Effect => {
    const effect = effects.get(key);
    if (effect === undefined) throw notDue(key);
    return effect;
  };

  const targetOf = (effect: Effect): EffectTarget => {
    const { plan, report } = effect;
    switch (effect.stage) {
      case 'commit': {
        const { worktree } = effect.audits;
        return {
          // Nothing of a commit is found: its worktree holds it, and the push finds the branch.
          find: async () => undefined,
          apply: async (_key, signal) => {
            const path = await worktree.open(AUDITS_BRANCH, signal);
            // Read here, not when the batch started: another recipe's stocktake of the repository
            // may have filed its findings since.
            const held = await worktree.read(path, report.findingsPath, signal, true);
            const text = sharedFindingsText(report.findingsText, held);
            await worktree.write(path, [{ path: report.findingsPath, text }], signal);
            const message = `Add the stocktake of ${plan.repo} at ${shortCommit(plan.commit)}`;
            return worktree.commit(path, message, signal);
          },
        };
      }
      case 'push': {
        const { push, base } = effect.audits;
        return scannedPush(push, AUDITS_BRANCH, base, CommitSha.parse(effect.commit));
      }
      case 'comment':
        return keyedComment(marks, brewery, plan.issue, (key) =>
          markedComment(report.comment, key),
        );
    }
  };

  /** What the ledger holds of the push, when the commit is. */
  const pushed = (state: State, ref: AttemptRef): PushResult | undefined => {
    const result = PushResult.safeParse(state.effects.get(effectKey.encode(keyOf(ref, 'push'))));
    return result.success ? result.data : undefined;
  };

  return {
    due: (state, ref) => {
      const said = read(state, ref);
      if ('reason' in said) return [];
      const { plan, report } = said;
      const commentKey = keyOf(ref, 'comment');
      effects.set(effectKey.encode(commentKey), { stage: 'comment', plan, report });
      if (audits === undefined) return [commentKey];
      const commitKey = keyOf(ref, 'commit');
      effects.set(effectKey.encode(commitKey), { stage: 'commit', plan, report, audits });
      const commit = CommitSha.safeParse(state.effects.get(effectKey.encode(commitKey)));
      if (!commit.success) return [commitKey];
      const pushKey = keyOf(ref, 'push');
      const push = { stage: 'push', plan, report, audits, commit: commit.data } as const;
      effects.set(effectKey.encode(pushKey), push);
      const answer = pushed(state, ref);
      // The comment follows a push that went: a refused or rejected one ends the action instead.
      if (answer === undefined || pushStopped(AUDITS_BRANCH, answer) !== undefined) {
        return [commitKey, pushKey];
      }
      return [commitKey, pushKey, commentKey];
    },
    target: {
      find: async (key, signal) => targetOf(effectOf(key)).find(key, signal),
      apply: async (key, signal) => targetOf(effectOf(key)).apply(key, signal),
    },
    ending: (state, ref): Ending => {
      const said = read(state, ref);
      if ('reason' in said) return { kind: 'failed', retryable: false, reason: said.reason };
      return (
        pushStopped(AUDITS_BRANCH, pushed(state, ref)) ?? {
          kind: 'succeeded',
          output: audits === undefined ? {} : { findingsPath: said.report.findingsPath },
        }
      );
    },
  };
};
