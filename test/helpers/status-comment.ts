// The status comment of a batch, with the arguments of `renderStatus` named, so a test sets only
// those it cares about and a change to the order of its parameters breaks the one place here.

import type { Batch } from '../../src/engine/fold.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';

type Arguments = Parameters<typeof renderStatus>;

/** What a test may give `renderStatus` besides the batch, each by the name of its parameter. */
export interface StatusCommentOptions {
  steps?: Arguments[1];
  isCommit?: Arguments[2];
  paused?: Arguments[3];
  sensitive?: Arguments[4];
  brief?: Arguments[5];
  left?: Arguments[6];
  open?: Arguments[7];
  pairs?: Arguments[8];
  stateBranchUrl?: Arguments[9];
  planComment?: Arguments[10];
  subIssues?: Arguments[11];
  subOrderPulls?: Arguments[12];
  /** The Brewery issue the comment is on. */
  order?: Arguments[13];
  /** How the comment's `Next:` line names the batch's work. */
  called?: Arguments[14];
  filed?: Arguments[15];
  /** The gh login of the driver that writes the comment, which names who answered or stopped (ADR 0497). */
  login?: Arguments[16];
}

/** The text of the status comment `renderStatus` writes for `batch`. */
export const statusCommentOf = (batch: Batch, given: StatusCommentOptions = {}): string =>
  renderStatus(
    batch,
    given.steps,
    given.isCommit,
    given.paused,
    given.sensitive,
    given.brief,
    given.left,
    given.open,
    given.pairs,
    given.stateBranchUrl,
    given.planComment,
    given.subIssues,
    given.subOrderPulls,
    given.order,
    given.called,
    given.filed,
    given.login,
  );
