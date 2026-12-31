// What a review of a pull request reads of the issue its batch brews.

import type { Batch } from './fold.ts';
import type { OrderCheck } from './order-changes.ts';

/** What a review reads in place of an issue's text that changed since its approval. */
export const ISSUE_LEFT_OUT =
  '[left out: the issue changed after it was approved, so the review does not read it]';

export interface ReviewedIssueOptions {
  /** The body of the batch's issue as it is now. */
  orderText: (batch: Batch, signal?: AbortSignal) => Promise<string>;
  orderCheck: OrderCheck;
}

export const reviewedIssue =
  (_options: ReviewedIssueOptions) =>
  async (_batch: Batch, _signal?: AbortSignal): Promise<string> => {
    throw new Error('not implemented');
  };
