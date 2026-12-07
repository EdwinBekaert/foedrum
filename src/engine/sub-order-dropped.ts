// `foedrum drop` (ADR 1570): a person records that sub-orders are not built. decide refuses the
// whole command when one sub-order cannot take the record; the fold then keeps it from keeping its
// order open and from being ordered.

import { forAPerson } from '../schemas/claude-folder.ts';
import type { State } from './fold.ts';
import { mergedOf } from './ready-set.ts';
import { liveBatchRefusal, namedTwice } from './sub-order-merged.ts';

/** Why `issue` cannot be recorded dropped, or undefined when it can. */
const refusalOf = (state: State, issue: number): string | undefined => {
  const subOrder = state.subOrders.get(issue);
  if (subOrder === undefined) return `#${issue} is no sub-order of a split order`;
  if (subOrder.dropped !== undefined)
    return `#${issue} already dropped: ${subOrder.dropped.reason}`;
  if (subOrder.cancelled) return `#${issue} was left out of its order's latest breakdown`;
  // A person's entry is no part of the order's merge or end.
  if (forAPerson(subOrder.touches)) return `#${issue} is a person's entry, with no pull request`;
  const [merged] = mergedOf(state, issue);
  if (merged !== undefined) return `#${issue} already merged in ${merged}`;
  return liveBatchRefusal(state, subOrder, issue);
};

/**
 * Why the record that `subOrders` are not built, for `reason`, is refused, the first reason that
 * has one, or undefined when every sub-order can take it.
 */
export const droppedRefusal = (
  state: State,
  subOrders: readonly number[],
  reason: string,
): string | undefined => {
  if (reason.trim() === '') return 'a reason is needed: say why the sub-orders are not built';
  const twice = namedTwice(subOrders);
  if (twice !== undefined) return twice;
  for (const issue of subOrders) {
    const why = refusalOf(state, issue);
    if (why !== undefined) return why;
  }
  return undefined;
};
