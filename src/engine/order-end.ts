// The end of a split order: each sub-order its latest breakdown keeps, with its latest batch's
// state and the release that followed its merge, and whether every one of them merged, or which
// keep the order open and why. The order's status comment shows it, and the close of the
// order's Brewery issue waits for it (`brewery-closes.ts`).

import { planOf } from '../schemas/plan.ts';
import { type BatchState, batchState } from './batch-state.ts';
import type { Batch, Release, State, SubOrder } from './fold.ts';
import { approvedPlan } from './plan-applied.ts';
import { openedPullRequest } from './pull-request.ts';
import { mergedOf, releaseAfterMerge } from './ready-set.ts';
import { type SubOrderPullRequest, subOrderPullRequests } from './sibling-pull-requests.ts';

/** Why a sub-order keeps its order open: it cannot merge until a person acts on it. */
export type LeftWhy =
  | 'cancelled'
  | 'closed without merging'
  | 'needs refinement'
  | 'waits for a dropped sub-order';

/** A sub-order of the order, in merge order, as the order's status comment rolls it up. */
export interface SubOrderRow extends SubOrderPullRequest {
  /** Its latest batch's state, or undefined while it has none. */
  now?: BatchState;
  /** The first release of its repository recorded after its merge. */
  release?: Release;
  /** Why it keeps the order open, when it does; a sub-order only waiting has none. */
  left?: LeftWhy;
}

/** Whether every sub-order merged, with their pull requests, or which are left and why. */
export type OrderEnd =
  | { kind: 'done'; pullRequests: readonly string[] }
  | { kind: 'open'; left: readonly { subOrder: number; why: LeftWhy }[] };

/** Whether the approved plan entry `subOrder` was opened from was marked not ready. */
const notReady = (state: State, { plan }: SubOrder): boolean => {
  if (plan === undefined) return false;
  const ended = state.batches.get(plan.batchId)?.steps.get(plan.stepId)?.attempts.get(plan.attempt);
  if (ended?.phase !== 'finished' || ended.outcome.kind !== 'succeeded') return false;
  const entry = planOf(ended.outcome.output)?.subOrders.find(({ id }) => id === plan.entry);
  return entry?.ready === false;
};

/** Whether a breakdown holds `issue` behind a sub-order a person dropped, which never merges. */
const waitsForDropped = (state: State, issue: number): boolean =>
  [...state.orders.values()].some(({ dependencies }) =>
    dependencies.some(
      ({ subOrder, blockedBy }) =>
        subOrder === issue && state.subOrders.get(blockedBy)?.dropped !== undefined,
    ),
  );

/** Why `row`'s sub-order keeps the order open, or undefined: merged, dropped, or only waiting. */
const leftWhy = (state: State, row: SubOrderPullRequest): LeftWhy | undefined => {
  if (row.state === 'merged' || row.state === 'dropped') return undefined;
  const subOrder = state.subOrders.get(row.subOrder);
  if (subOrder === undefined) return undefined;
  const latest = subOrder.batchIds.at(-1);
  if (latest === undefined) {
    if (notReady(state, subOrder)) return 'needs refinement';
    return waitsForDropped(state, row.subOrder) ? 'waits for a dropped sub-order' : undefined;
  }
  if (state.batches.get(latest)?.lane.kind === 'cancelled') return 'cancelled';
  // A newer batch brewing again is only waiting.
  const closed = row.state === 'closed' && openedPullRequest(state, latest) === row.pullRequest;
  return closed ? 'closed without merging' : undefined;
};

/** The sub-orders order `order`'s latest breakdown keeps, in merge order, as rows. */
export const subOrderRows = (state: State, order: number): SubOrderRow[] =>
  subOrderPullRequests(state, order).map((row) => {
    const latest = state.subOrders.get(row.subOrder)?.batchIds.at(-1);
    const batch = latest === undefined ? undefined : state.batches.get(latest);
    // A sub-order is never split itself: its batch has no rows of its own.
    const now = batch === undefined ? undefined : batchState(batch);
    const release = row.state === 'merged' ? releaseAfterMerge(state, row.subOrder) : undefined;
    const left = leftWhy(state, row);
    return {
      ...row,
      ...(now === undefined ? {} : { now }),
      ...(release === undefined ? {} : { release }),
      ...(left === undefined ? {} : { left }),
    };
  });

/**
 * The rows of the split order `batch` brews, none for a batch that was not split: under the number
 * of the order that lists the batch, its Brewery issue's, which a claimed batch's is not its target
 * issue's.
 */
export const batchRows = (state: State, batch: Batch): SubOrderRow[] =>
  batch.decomposed === true
    ? [...state.orders.values()]
        .filter(({ batchIds }) => batchIds.includes(batch.id))
        .flatMap(({ issue }) => subOrderRows(state, issue))
    : [];

/**
 * Whether every sub-order of the breakdown of `batch` has a pull request that merged, or undefined
 * for a batch that was not split: the claim of a claimed batch waits for it. A batch
 * whose plan is approved but not yet recorded as a breakdown is split already, with none merged:
 * the pass that opens its sub-issues must not release its claim.
 */
export const splitMerged = (state: State, batch: Batch): boolean | undefined => {
  if (batch.decomposed !== true) return approvedPlan(batch) === undefined ? undefined : false;
  const rows = batchRows(state, batch);
  return (
    rows.length > 0 &&
    rows.every(
      ({ subOrder, state: where }) => where === 'dropped' || mergedOf(state, subOrder).length > 0,
    )
  );
};

/** The sub-orders among `rows` a person dropped (ADR 1570). */
export const droppedOf = (rows: readonly SubOrderRow[]): number[] =>
  rows.filter(({ state }) => state === 'dropped').map(({ subOrder }) => subOrder);

/**
 * Whether a person dropped every sub-order of the breakdown of `batch`, so nothing of it merged, or
 * only some (ADR 1570); undefined when none was dropped.
 */
export const splitDropped = (state: State, batch: Batch): 'all' | 'some' | undefined => {
  const rows = batchRows(state, batch);
  const dropped = droppedOf(rows).length;
  if (dropped === 0) return undefined;
  return dropped === rows.length ? 'all' : 'some';
};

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

/**
 * The merged pull requests of the sub-orders of the breakdown of `batch`, with the repository of
 * the sub-order, each pull request once: sub-orders bottled together share one.
 */
export const splitPullRequests = (
  state: State,
  batch: Batch,
): { repo: string; pullRequest: string }[] => {
  const merged = new Map<string, string>();
  for (const { repo, subOrder } of batchRows(state, batch)) {
    for (const pullRequest of mergedOf(state, subOrder)) merged.set(pullRequest, repo);
  }
  return [...merged].map(([pullRequest, repo]) => ({ repo, pullRequest }));
};
