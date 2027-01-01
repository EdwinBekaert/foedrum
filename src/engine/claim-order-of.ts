// The Brewery issue that is the order of a claimed target-repository issue, and the order a
// Brewery issue stands for, read from the ledger of the folded state alone, so the fold can use
// them without loading the claim's other readings.

import type { OrderRef } from '../schemas/events.ts';
import { effectKey } from './effect-key.ts';
import type { Batch, State } from './fold.ts';
import { type ClaimOrder, orderEffects, same } from './issue-claims.ts';

// The Brewery issue the batch opened, as the ledger recorded it; a result that is no issue number
// never names one.
const openedBy = (state: State, batchId: string): number | undefined => {
  const result = state.effects.get(effectKey.encode({ batchId, effect: orderEffects.open }));
  return typeof result === 'number' && Number.isSafeInteger(result) && result > 0
    ? result
    : undefined;
};

// A person deleted the Brewery issue, as the batch's reopen or close found it.
const foundGone = (state: State, batchId: string, effect: string): boolean =>
  state.effects.get(effectKey.encode({ batchId, effect })) === 'gone';

/** The batch's own Brewery issue, given the one the batches before it left (`earlier`). */
const ownOrder = (state: State, batchId: string, earlier: number | undefined) =>
  openedBy(state, batchId) ??
  (foundGone(state, batchId, orderEffects.reopen) ? undefined : earlier);

// The batch is cancelled and the ledger records `effect` of its release.
export const cancelledAfter = (state: State, batchId: string, effect: string): boolean =>
  state.batches.get(batchId)?.lane.kind === 'cancelled' &&
  state.effects.has(effectKey.encode({ batchId, effect }));

// The batch closed its Brewery issue for good: a cancel did, and so did the release of a claimed
// pull request on tap, which `foedrum pr` orders again onto an issue of its own.
const closedForGood = (state: State, batchId: string): boolean => {
  const batch = state.batches.get(batchId);
  const over =
    batch?.lane.kind === 'cancelled' ||
    (batch?.lane.kind === 'on_tap' && batch.claimedPullRequest !== undefined);
  return over && state.effects.has(effectKey.encode({ batchId, effect: orderEffects.close }));
};

/** The Brewery issue the batch leaves for the next batch of its issue. */
export const leftBy = (state: State, batchId: string, earlier: number | undefined) =>
  // The Brewery issue is then no order any more: unlike a merge's close, no later batch reopens it.
  foundGone(state, batchId, orderEffects.close) || closedForGood(state, batchId)
    ? undefined
    : ownOrder(state, batchId, earlier);

/** The Brewery issue of the claimed batch `batchId`; none for a batch of a Brewery issue. */
export const claimOrderOf = (state: State, batchId: string): ClaimOrder => {
  const batch = state.batches.get(batchId);
  if (batch?.repo === undefined) return {};
  const { repo, issue } = batch;
  // The batches of the issue before this one, in the order they were ordered.
  let earlier: number | undefined;
  for (const other of state.batches.values()) {
    if (other.id === batchId) break;
    if (other.issue !== issue || other.repo === undefined || !same(other.repo, repo)) continue;
    earlier = leftBy(state, other.id, earlier);
  }
  const own = ownOrder(state, batchId, earlier);
  const gone = foundGone(state, batchId, orderEffects.reopen);
  return {
    ...(earlier === undefined ? {} : { earlier: { issue: earlier, ...(gone ? { gone } : {}) } }),
    ...(own === undefined ? {} : { issue: own }),
  };
};

/** The latest claimed batch of each Brewery issue that is a claimed issue's order. */
export type Claims = ReadonlyMap<number, Batch>;

/**
 * Every claim of `state`, in one pass over its batches: a caller that asks for many orders reads it
 * once and passes it on. The fold writes a state's maps in place, so it holds until the next event.
 */
export const claimsByOrder = (state: State): Claims => {
  // The Brewery issue each claimed issue has so far, by `<repo in lower case>#<issue>`: one pass.
  const orders = new Map<string, number | undefined>();
  const claims = new Map<number, Batch>();
  for (const batch of state.batches.values()) {
    if (batch.repo === undefined) continue;
    const key = `${batch.repo.toLowerCase()}#${batch.issue}`;
    const earlier = orders.get(key);
    const own = ownOrder(state, batch.id, earlier);
    if (own !== undefined) claims.set(own, batch);
    orders.set(key, leftBy(state, batch.id, earlier));
  }
  return claims;
};

/** The latest claimed batch whose order is the Brewery issue `issue`, or undefined. */
export const claimOfOrder = (state: State, issue: number): Batch | undefined =>
  claimsByOrder(state).get(issue);

/**
 * The order the Brewery issue `issue` stands for: the claimed target issue whose order it is, or its
 * own number. A pause, a rank and the open-order limit know an order by it, the breakdown by its
 * Brewery issue's number. `claims` are the state's, for a caller that asks for many.
 */
export const orderRefOf = (
  state: State,
  issue: number,
  claims: Claims = claimsByOrder(state),
): OrderRef => {
  const claimed = claims.get(issue);
  return claimed?.repo === undefined ? { issue } : { issue: claimed.issue, repo: claimed.repo };
};

/**
 * `ticket` by each name an order of it may have: an alias may name the Brewery `brewery` itself,
 * whose issue has an order by its number alone, and one claimed by that alias by its repository.
 */
export const namesOf = (ticket: OrderRef, brewery: string | undefined): OrderRef[] => {
  const { issue, repo } = ticket;
  const own = brewery !== undefined && (repo === undefined || same(repo, brewery));
  return own ? [{ issue }, { issue, repo: brewery }] : [ticket];
};

/** What the ledger keeps with `ticket` for `namesOf`: the Brewery `brewery`, of an issue of its own. */
export const breweryOf = ({ repo }: OrderRef, brewery: string | undefined): { brewery?: string } =>
  repo === undefined && brewery !== undefined ? { brewery } : {};

/**
 * The Brewery issue that routes a batch and shows its status comment and lane label: a Brewery
 * issue's batch's own, and a claimed batch's order once the ledger records it, never the target
 * issue's number.
 */
export const breweryIssueOf = (state: State, batch: Batch): number | undefined =>
  batch.repo === undefined ? batch.issue : claimOrderOf(state, batch.id).issue;
