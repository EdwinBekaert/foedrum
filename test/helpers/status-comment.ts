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
  usageWindows?: Arguments[5];
  brief?: Arguments[6];
  left?: Arguments[7];
  open?: Arguments[8];
  pairs?: Arguments[9];
  stateBranchUrl?: Arguments[10];
  planComment?: Arguments[11];
  subIssues?: Arguments[12];
  subOrderPulls?: Arguments[13];
  /** The Brewery issue the comment is on. */
  order?: Arguments[14];
  /** How the comment's `Next:` line names the batch's work. */
  called?: Arguments[15];
  filed?: Arguments[16];
  /** The gh login of the driver that writes the comment, which names who answered or stopped (ADR 0497). */
  login?: Arguments[17];
}

/** The text of the status comment `renderStatus` writes for `batch`. */
export const statusCommentOf = (batch: Batch, given: StatusCommentOptions = {}): string =>
  renderStatus(
    batch,
    given.steps,
    given.isCommit,
    given.paused,
    given.sensitive,
    given.usageWindows,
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
