// The command that records the breakdown of an order into sub-orders (ADR 0211), with no
// dependencies: a test names only the order's batch and the sub-orders' issues.

import type { Command } from '../../src/engine/decide.ts';

/** `batchId` is broken down into the sub-orders `issues`, each touching `repo`. */
export const decomposedCommand = (
  batchId: string,
  issues: readonly number[],
  repo: string,
): Command => ({
  kind: 'record',
  event: {
    type: 'order.decomposed',
    batchId,
    subOrders: issues.map((issue) => ({ issue, repo })),
    dependencies: [],
  },
});
