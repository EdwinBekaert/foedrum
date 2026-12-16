// The report action of the stocktake recipe as the driver runs it: the findings file is committed
// to the Brewery's branch `foedrum/audits/stocktake` and pushed, and the report is commented on the Brewery
// issue, each a ledger effect found by its key, so a kill between them never pushes or comments
// twice (I4). Nothing is written to the repository the stocktake read.

import type { IsCommit } from '../formats/secrets.ts';
import { messageOf } from '../platform/errors.ts';
import { CommitSha, MAX_REFUSED, PushResult } from '../schemas/store.ts';
import type { AttemptRef } from './attempt-key.ts';
import { commentId, effectMarker, type IssueMarks, markedComment } from './claim-effects.ts';
import type { Ending } from './decide.ts';
import type { DriverActions } from './driver.ts';
import { effectKey } from './effect-key.ts';
import type { EffectTarget } from './effects.ts';
import type { State } from './fold.ts';
import type { LearningWorktree } from './learning-pull-requests.ts';
import type { BranchPush } from './pull-request-actions.ts';
import {
  AUDITS_BRANCH,
  type StocktakePlan,
  type StocktakeReport,
  shortCommit,
  stocktakeReport,
} from './stocktake.ts';

export interface StocktakeActionsOptions {
  /**
   * The Brewery's clone: a worktree of its branch `foedrum/audits/stocktake`, the push to its remote
   * and the base branch the push's scan starts from while that branch is not on the remote. The shell
   * gives none yet.
   */
  audits: { worktree: LearningWorktree; push: BranchPush; base: string } | undefined;
  marks: Pick<IssueMarks, 'findComment' | 'comment'>;
  /** The Brewery repository, `owner/name`: where the report is commented. */
  brewery: string;
  isCommit: IsCommit;
  /** What the report says, read from the batch's recorded steps; it throws when they cannot be read. */
  plan: (state: State, ref: AttemptRef) => StocktakePlan;
}

type Stage = 'commit' | 'push' | 'comment';

/** What one effect does, as `due` worked it out. */
interface Effect {
  stage: Stage;
  plan: StocktakePlan;
  report: StocktakeReport;
  /** The commit of the findings file: the push's and the comment's, after the commit's own. */
  commit?: string;
}

/** The findings the blocked summary names; it counts the rest. */
const NAMED_FINDINGS = 3;

/** The effects of this action are named `stocktake.<stage>`, which routes them to it. */
export const STOCKTAKE_EFFECT = /^stocktake\./;

const keyOf = (ref: AttemptRef, stage: Stage) => ({ ...ref, effect: `stocktake.${stage}` });

const notDue = (key: string): Error => new Error(`No stocktake effect ${key} is due`);

const noEffect = async (key: string): Promise<never> => {
  throw notDue(key);
};

/**
 * The report action where the shell gives no clone of the Brewery: nothing is written, and the
 * attempt is blocked on its environment. The openPullRequest action never gets the step, since it
 * would push the repository the stocktake read.
 */
export const stocktakeWithoutClone: DriverActions = {
  due: () => [],
  target: { find: noEffect, apply: noEffect },
  ending: () => ({
    kind: 'blocked',
    blockerKind: 'environment',
    summary: `the shell gives no clone of the Brewery to commit the findings file to ${AUDITS_BRANCH} in`,
  }),
};

/** The report action's effects and ending, for the driver. */
export const stocktakeActions = (options: StocktakeActionsOptions): DriverActions => {
  const { audits, marks, brewery, isCommit } = options;
  if (audits === undefined) throw new Error('not implemented');
  const { worktree, push } = audits;

  /** What the report says, or why the batch's steps cannot be read. */
  const read = (
    state: State,
    ref: AttemptRef,
  ): { plan: StocktakePlan; report: StocktakeReport } | { reason: string } => {
    try {
      const plan = options.plan(state, ref);
      return { plan, report: stocktakeReport({ ...plan, isCommit }) };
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

  const targetOf = (key: string, effect: Effect): EffectTarget => {
    const { plan, report } = effect;
    switch (effect.stage) {
      case 'commit':
        return {
          // Nothing of a commit is found: its worktree holds it, and the push finds the branch.
          find: async () => undefined,
          apply: async (_key, signal) => {
            const path = await worktree.open(AUDITS_BRANCH, signal);
            const file = { path: report.findingsPath, text: report.findingsText };
            await worktree.write(path, [file], signal);
            const message = `Add the stocktake of ${plan.repo} at ${shortCommit(plan.commit)}`;
            return worktree.commit(path, message, signal);
          },
        };
      case 'push': {
        const commit = CommitSha.parse(effect.commit);
        const result: PushResult = { branch: AUDITS_BRANCH, commit, from: commit };
        return {
          // Pushed by a run that was killed before it recorded the push.
          find: async (_key, signal) =>
            (await push.remoteTip(AUDITS_BRANCH, signal)) === commit ? { result } : undefined,
          // Nothing leaves the machine before the scan of the commit, never by force.
          apply: async (_key, signal): Promise<PushResult> => {
            const parent = await push.commit(`${commit}^`, signal);
            const found = await push.secretScan(parent, commit, signal);
            if (found.length > 0) return { ...result, refused: found.slice(0, MAX_REFUSED) };
            const answer = await push.push(commit, AUDITS_BRANCH, signal);
            return answer === undefined ? result : { ...result, rejected: answer.rejected };
          },
        };
      }
      case 'comment':
        return {
          find: async (_key, signal) => {
            const id = await marks.findComment(brewery, plan.issue, effectMarker(key), signal);
            return id === undefined ? undefined : { result: commentId(id) };
          },
          apply: async (_key, signal) =>
            commentId(
              await marks.comment(brewery, plan.issue, markedComment(report.comment, key), signal),
            ),
        };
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
      const commitKey = keyOf(ref, 'commit');
      effects.set(effectKey.encode(commitKey), { stage: 'commit', plan, report });
      const commit = CommitSha.safeParse(state.effects.get(effectKey.encode(commitKey)));
      if (!commit.success) return [commitKey];
      const pushKey = keyOf(ref, 'push');
      effects.set(effectKey.encode(pushKey), { stage: 'push', plan, report, commit: commit.data });
      const answer = pushed(state, ref);
      // The comment follows a push that went: a refused or rejected one ends the action instead.
      if (answer === undefined || answer.refused !== undefined || answer.rejected !== undefined) {
        return [commitKey, pushKey];
      }
      const commentKey = keyOf(ref, 'comment');
      effects.set(effectKey.encode(commentKey), { stage: 'comment', plan, report });
      return [commitKey, pushKey, commentKey];
    },
    target: {
      find: async (key, signal) => targetOf(key, effectOf(key)).find(key, signal),
      apply: async (key, signal) => targetOf(key, effectOf(key)).apply(key, signal),
    },
    ending: (state, ref): Ending => {
      const said = read(state, ref);
      if ('reason' in said) return { kind: 'failed', retryable: false, reason: said.reason };
      const answer = pushed(state, ref);
      if (answer?.refused !== undefined) {
        const named = answer.refused
          .slice(0, NAMED_FINDINGS)
          .map(({ kind, place }) => `${kind} in ${place}`);
        const more = answer.refused.length - named.length;
        const list = [...named, ...(more > 0 ? [`and ${more} more`] : [])].join('; ');
        return {
          kind: 'blocked',
          blockerKind: 'environment',
          summary: `the push to ${AUDITS_BRANCH} stopped before anything left the machine: its commit holds what looks like a secret, or what the scan cannot read (ADR 0079): ${list}`,
        };
      }
      if (answer?.rejected !== undefined) {
        return {
          kind: 'blocked',
          blockerKind: 'environment',
          summary: `the push to ${AUDITS_BRANCH} was refused by the remote, so nothing was pushed: ${answer.rejected}`,
        };
      }
      return { kind: 'succeeded', output: { findingsPath: said.report.findingsPath } };
    },
  };
};
