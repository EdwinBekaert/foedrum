// The end of an order and its dropped sub-orders, read from the sub-order rows they are given
// alone, so the batch state can show them without loading what builds the rows (`order-end.ts`).

import type { OrderEnd, SubOrderRow } from './order-end.ts';

/** The sub-orders among `rows` a person dropped (ADR 1570). */
export const droppedOf = (rows: readonly SubOrderRow[]): number[] =>
  rows.filter(({ state }) => state === 'dropped').map(({ subOrder }) => subOrder);

/**
 * The end of an order with `rows`, or undefined for one with none. Done needs every pull request
 * merged, or its sub-order dropped (ADR 1570), and no release: a release a sub-order waited for is
 * behind its merge already.
 */
export const orderEnd = (rows: readonly SubOrderRow[]): OrderEnd | undefined => {
  if (rows.length === 0) return undefined;
  const pullRequests = rows.flatMap(({ state, pullRequest }) =>
    state === 'merged' && pullRequest !== undefined ? [pullRequest] : [],
  );
  if (pullRequests.length + droppedOf(rows).length === rows.length)
    return { kind: 'done', pullRequests };
  return {
    kind: 'open',
    left: rows.flatMap(({ subOrder, left }) =>
      left === undefined ? [] : [{ subOrder, why: left }],
    ),
  };
};
