// The report action of the stocktake recipe as the driver runs it: the findings file is committed
// to the Brewery's branch `foedrum/audits/stocktake` and pushed, and the report is commented on the Brewery
// issue, each a ledger effect found by its key, so a kill between them never pushes or comments
// twice (I4). Where the shell gives no clone of the Brewery the comment alone is made, and says the
// findings file is not written. Nothing is written to the repository the stocktake read.
// `filingActions` is that commit, push and comment, which the pilot's writeFindings action makes too.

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
import type { LearningDestination, LearningWorktree } from './learning-pull-requests.ts';
import type { BranchPush } from './pull-request-actions.ts';
import {
  AUDITS_BRANCH,
  type StocktakePlan,
  sharedFindingsText,
  shortCommit,
  stocktakeReport,
} from './stocktake.ts';

/** The Brewery's clone as a file is committed in it. */
export type BreweryClone = Pick<LearningDestination, 'worktree' | 'push' | 'base'>;

export interface StocktakeActionsOptions {
  /**
   * The Brewery's clone: a worktree of its branch `foedrum/audits/stocktake`, the push to its remote
   * and the base branch the push's scan starts from while that branch is not on the remote. Without
   * it the findings file is not written.
   */
  audits: BreweryClone | undefined;
  marks: Pick<IssueMarks, 'findComment' | 'comment'>;
  /** The Brewery repository, `owner/name`: where the report is commented. */
  brewery: string;
  isCommit: IsCommit;
  /** What the report says, read from the batch's recorded steps; it throws when they cannot be read. */
  plan: (state: State, ref: AttemptRef) => StocktakePlan;
}

/** What one attempt files in the Brewery and comments, as read from its batch. */
export interface Filing {
  /** The Brewery's branch the file is committed to. */
  branch: string;
  /** The Brewery issue commented on. */
  issue: number;
  message: string;
  findingsPath: string;
  /** The text of the file at `findingsPath`, for the worktree at `path`. */
  text: (worktree: LearningWorktree, path: string, signal?: AbortSignal) => Promise<string>;
  /** The comment; `commit` is the pushed commit of the file, none without a clone. */
  comment: (key: string, commit: string | undefined) => MarkedComment;
}

export interface FilingActionsOptions {
  /** The effects are named `<name>.<stage>`. */
  name: string;
  /** Without it the comment alone is made. */
  clone: BreweryClone | undefined;
  marks: Pick<IssueMarks, 'findComment' | 'comment'>;
  brewery: string;
  /** It throws when the batch's steps cannot be read. */
  read: (state: State, ref: AttemptRef) => Filing;
}

type Stage = 'commit' | 'push' | 'comment';

/** The findings the blocked summary names; it counts the rest. */
const NAMED_FINDINGS = 3;

/** The commit to the Brewery's `branch` of the file `fileIn` gives for its worktree. */
const fileCommit = (
  worktree: LearningWorktree,
  branch: string,
  message: string,
  fileIn: (path: string, signal?: AbortSignal) => Promise<ChangedFile>,
): EffectTarget => ({
  // Nothing of a commit is found: its worktree holds it, and the push finds the branch.
  find: async () => undefined,
  apply: async (_key, signal) => {
    const path = await worktree.open(branch, signal);
    await worktree.write(path, [await fileIn(path, signal)], signal);
    return worktree.commit(path, message, signal);
  },
});

/** A comment on the issue `issue` of `repo`, found again by the effect's key. */
const keyedComment = (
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
const scannedPush = (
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
const pushStopped = (branch: string, answer: PushResult | undefined): Ending | undefined => {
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

/** The effects and ending, for the driver, of an action that commits, pushes and comments a file. */
export const filingActions = (options: FilingActionsOptions): DriverActions => {
  const { name, clone, marks, brewery } = options;

  /** What the attempt files, or why the batch's steps cannot be read. */
  const read = (state: State, ref: AttemptRef): { filing: Filing } | { reason: string } => {
    try {
      return { filing: options.read(state, ref) };
    } catch (error) {
      return { reason: messageOf(error) };
    }
  };

  // The effect behind each key `due` gave; the driver asks `due` before it applies a key.
  const effects = new Map<string, EffectTarget>();
  const effectOf = (key: string): EffectTarget => {
    const effect = effects.get(key);
    if (effect === undefined) throw new Error(`No ${name} effect ${key} is due`);
    return effect;
  };

  const keyOf = (ref: AttemptRef, stage: Stage) => ({ ...ref, effect: `${name}.${stage}` });

  const recorded = (state: State, ref: AttemptRef, stage: Stage): unknown =>
    state.effects.get(effectKey.encode(keyOf(ref, stage)));

  /** What the ledger holds of the push, when the commit is. */
  const pushed = (state: State, ref: AttemptRef): PushResult | undefined =>
    PushResult.safeParse(recorded(state, ref, 'push')).data;

  return {
    due: (state, ref) => {
      const said = read(state, ref);
      if ('reason' in said) return [];
      const { filing } = said;
      const { branch, findingsPath } = filing;
      const due = (stage: Stage, effect: EffectTarget) => {
        const key = keyOf(ref, stage);
        effects.set(effectKey.encode(key), effect);
        return key;
      };
      const comment = (commit: string | undefined) =>
        due(
          'comment',
          keyedComment(marks, brewery, filing.issue, (key) => filing.comment(key, commit)),
        );
      if (clone === undefined) return [comment(undefined)];
      const { worktree, push, base } = clone;
      const commitKey = due(
        'commit',
        fileCommit(worktree, branch, filing.message, async (path, signal) => ({
          path: findingsPath,
          text: await filing.text(worktree, path, signal),
        })),
      );
      const commit = CommitSha.safeParse(recorded(state, ref, 'commit'));
      if (!commit.success) return [commitKey];
      const pushKey = due('push', scannedPush(push, branch, base, commit.data));
      const answer = pushed(state, ref);
      // The comment follows a push that went: a refused or rejected one ends the action instead.
      if (answer === undefined || pushStopped(branch, answer) !== undefined) {
        return [commitKey, pushKey];
      }
      return [commitKey, pushKey, comment(commit.data)];
    },
    target: {
      find: async (key, signal) => effectOf(key).find(key, signal),
      apply: async (key, signal) => effectOf(key).apply(key, signal),
    },
    ending: (state, ref): Ending => {
      const said = read(state, ref);
      if ('reason' in said) return { kind: 'failed', retryable: false, reason: said.reason };
      const { branch, findingsPath } = said.filing;
      return (
        pushStopped(branch, pushed(state, ref)) ?? {
          kind: 'succeeded',
          output: clone === undefined ? {} : { findingsPath },
        }
      );
    },
  };
};

/** The effects of this action are named `stocktake.<stage>`, which routes them to it. */
export const STOCKTAKE_EFFECT = /^stocktake\./;

/** The report action's effects and ending, for the driver. */
export const stocktakeActions = (options: StocktakeActionsOptions): DriverActions => {
  const { audits, marks, brewery, isCommit } = options;
  return filingActions({
    name: 'stocktake',
    clone: audits,
    marks,
    brewery,
    read: (state, ref) => {
      const plan = options.plan(state, ref);
      const report = stocktakeReport({ ...plan, isCommit }, audits !== undefined);
      return {
        branch: AUDITS_BRANCH,
        issue: plan.issue,
        message: `Add the stocktake of ${plan.repo} at ${shortCommit(plan.commit)}`,
        findingsPath: report.findingsPath,
        text: async (worktree, path, signal) => {
          // Read here, not when the batch started: another recipe's stocktake of the repository
          // may have filed its findings since.
          const held = await worktree.read(path, report.findingsPath, signal, true);
          return sharedFindingsText(report.findingsText, held);
        },
        comment: (key) => markedComment(report.comment, key),
      };
    },
  });
};
