// The report action of the stocktake recipe as the driver runs it: the findings file is committed
// to the Brewery's branch `foedrum/audits` and pushed, and the report is commented on the Brewery
// issue, each a ledger effect found by its key, so a kill between them never pushes or comments
// twice (I4). Nothing is written to the repository the stocktake read.

import type { IsCommit } from '../formats/secrets.ts';
import type { AttemptRef } from './attempt-key.ts';
import type { IssueMarks } from './claim-effects.ts';
import type { DriverActions } from './driver.ts';
import type { State } from './fold.ts';
import type { LearningWorktree } from './learning-pull-requests.ts';
import type { BranchPush } from './pull-request-actions.ts';
import type { StocktakePlan } from './stocktake.ts';

export interface StocktakeActionsOptions {
  /** The Brewery's clone: a worktree of its branch `foedrum/audits` and the push to its remote. */
  audits: { worktree: LearningWorktree; push: BranchPush };
  marks: Pick<IssueMarks, 'findComment' | 'comment'>;
  /** The Brewery repository, `owner/name`: where the report is commented. */
  brewery: string;
  isCommit: IsCommit;
  /** What the report says, read from the batch's recorded steps; it throws when they cannot be read. */
  plan: (state: State, ref: AttemptRef) => StocktakePlan;
}

/** The report action's effects and ending, for the driver. */
export const stocktakeActions = (_options: StocktakeActionsOptions): DriverActions => {
  throw new Error('not implemented');
};
