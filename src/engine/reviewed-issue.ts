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

/**
 * Reads the issue of a batch for a review of its pull request: its text while it is as it was
 * approved, else a line that says it changed. The review goes on without it, since it is asked for
 * long after the attempts, when no question to the engineer can approve the change any more.
 */
export const reviewedIssue =
  ({ orderText, orderCheck }: ReviewedIssueOptions) =>
  async (batch: Batch, signal?: AbortSignal): Promise<string> => {
    const text = await orderText(batch, signal);
    // Asked after the read, so an edit the text holds is one the check sees, and with no comment,
    // since a review reads none of the issue's.
    const proof = { heardUpTo: 0, approvedUpTo: undefined };
    const changes = await orderCheck(batch, signal, proof);
    return changes === undefined ? text : ISSUE_LEFT_OUT;
  };
