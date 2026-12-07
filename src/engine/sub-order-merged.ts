// `foedrum merged` (ADR 1496): a person records that sub-orders' work merged in a pull request no
// batch of theirs opened. decide refuses the whole command when one sub-order cannot take the
// record; the fold then counts the pull request as the sub-order's merged one (`mergedOf`).

import { forAPerson } from '../schemas/claude-folder.ts';
import { pullRequestOf } from '../schemas/events.ts';
import type { Batch, State, SubOrder } from './fold.ts';
import { mergedOf } from './ready-set.ts';

/** Whether `batch` can still end in a merge of its own: not cancelled, and not on tap with every pull request ended. */
const live = (batch: Batch): boolean => {
  const { lane } = batch;
  if (lane.kind === 'cancelled') return false;
  if (lane.kind !== 'on_tap') return true;
  const ends = batch.pullRequestEnds ?? {};
  return lane.pullRequests.some((url) => ends[url] === undefined);
};

/** Why `subOrder`, sub-order `issue`, cannot be recorded while its latest batch is live: end it first. */
export const liveBatchRefusal = (
  state: State,
  subOrder: SubOrder,
  issue: number,
): string | undefined => {
  const latest = state.batches.get(subOrder.batchIds.at(-1) ?? '');
  if (latest === undefined || !live(latest)) return undefined;
  return `#${issue} has a live batch (${latest.lane.kind.replace('_', ' ')}): end it first: foedrum cancel ${issue}`;
};

/** The first of `subOrders` named twice, as a refusal, or undefined. */
export const namedTwice = (subOrders: readonly number[]): string | undefined => {
  const twice = subOrders.find((issue, i) => subOrders.indexOf(issue) !== i);
  return twice === undefined ? undefined : `#${twice} is named twice`;
};

/** Why `issue` cannot be recorded merged in `pullRequest`, or undefined when it can. */
const refusalOf = (state: State, issue: number, pullRequest: string): string | undefined => {
  const subOrder = state.subOrders.get(issue);
  if (subOrder === undefined) return `#${issue} is no sub-order of a split order`;
  if (subOrder.cancelled) return `#${issue} was left out of its order's latest breakdown`;
  // A person's entry is no part of the order's merge or end (ADR 1266).
  if (forAPerson(subOrder.touches)) return `#${issue} is a person's entry, with no pull request`;
  if (subOrder.dropped !== undefined) return `#${issue} was dropped: ${subOrder.dropped.reason}`;
  const [merged] = mergedOf(state, issue);
  if (merged !== undefined) return `#${issue} already merged in ${merged}`;
  const liveWhy = liveBatchRefusal(state, subOrder, issue);
  if (liveWhy !== undefined) return liveWhy;
  const { repo } = pullRequestOf(pullRequest);
  if (repo.toLowerCase() !== subOrder.repo.toLowerCase()) {
    return `${pullRequest} is in ${repo}, not in #${issue}'s repository ${subOrder.repo}`;
  }
  return undefined;
};

/**
 * Why the record that `subOrders` merged in `pullRequest` is refused, the first sub-order's
 * reason that has one, or undefined when every one of them can take it.
 */
export const mergedRefusal = (
  state: State,
  subOrders: readonly number[],
  pullRequest: string,
): string | undefined => {
  const twice = namedTwice(subOrders);
  if (twice !== undefined) return twice;
  for (const issue of subOrders) {
    const why = refusalOf(state, issue, pullRequest);
    if (why !== undefined) return why;
  }
  return undefined;
};
