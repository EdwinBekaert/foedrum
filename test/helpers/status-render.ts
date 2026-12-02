// `renderStatus` as a driver whose gh login is known renders it, without the test counting the
// parameters between the steps and the login (ADR 0497).

import type { Batch } from '../../src/engine/fold.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';

type RenderArgs = Parameters<typeof renderStatus>;

/**
 * The status text of `batch` with `steps`, as a driver whose gh login is `login` writes it. The
 * login is the 18th parameter of `renderStatus`: the tuple type makes the typecheck fail when a
 * parameter is added or removed before it, so the login never lands in another slot unseen. The
 * pause is the fourth parameter, which a batch that is paused passes (ADR 0509).
 */
export const renderStatusAs = (
  batch: Batch,
  steps: readonly string[],
  login: NonNullable<RenderArgs[17]>,
  paused?: RenderArgs[3],
): string => {
  const args: RenderArgs = [
    batch,
    steps,
    // isCommit, sensitive, usageWindows, brief, left, open, pairs, stateBranchUrl,
    // planComment, subIssues, subOrderPulls, order, called, filed: their defaults.
    undefined,
    paused,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    login,
  ];
  return renderStatus(...args);
};
