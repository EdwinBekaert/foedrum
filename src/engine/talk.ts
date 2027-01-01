// What a discussion and `foedrum not-now` decide from a ticket and the event log
// (docs/design/humans/barkeeper.md). Pure.

import { createHash } from 'node:crypto';
import { OrderRef } from '../schemas/events.ts';
import { z } from '../schemas/zod.ts';
import { breweryIssueOf, claimOfOrder, orderRefOf } from './claim-order-of.ts';
import { type Batch, brewedOut, type Lane, orderKey, orderOver, type State } from './fold.ts';
import { same } from './issue-claims.ts';
import { SUB_ORDER } from './plan-issues.ts';
import type { Visibility } from './sibling-pull-requests.ts';
import { sameRepo } from './task-tree.ts';

/** The label of a ticket that waits for a talk. */
export const TALK_LABEL = 'discuss first';

const digest = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** What a discussion last read of its ticket, to tell whether its title or text changed since. */
export const readMark = (title: string, body: string): string => digest([title, body]);

/** What a not now holds for: it ends once any of this changes. */
export const notNowMark = (ticket: {
  title: string;
  body: string;
  labels: readonly string[];
  comments: readonly { id: number; body: string; updated: string }[];
}): string =>
  digest([
    ticket.title,
    ticket.body,
    [...ticket.labels].sort(),
    ticket.comments.map(({ id, body, updated }) => [id, body, updated]),
  ]);

/** What the ledger keeps of a not now, and of one a session found ended. */
export const NotNow = z.strictObject({
  talk: z.enum(['not-now', 'not-now-ended']),
  order: OrderRef,
  mark: z.string(),
});
export type NotNow = z.infer<typeof NotNow>;

/** The latest not now of each ticket that no session found ended. */
export const notNows = (state: State): NotNow[] => {
  const latest = new Map<string, NotNow>();
  for (const result of state.effects.values()) {
    const found = NotNow.safeParse(result);
    if (!found.success) continue;
    const { talk, order, mark } = found.data;
    const key = orderKey(order);
    if (talk === 'not-now') latest.set(key, found.data);
    // Only the one that was found ended: one recorded during that read stays.
    else if (latest.get(key)?.mark === mark) latest.delete(key);
  }
  return [...latest.values()];
};

/**
 * Whether `ticket`, of the Brewery `brewery` when it names no repository, is a sub-order of an
 * approved plan. Sub-orders are Brewery issues, whose numbers `state` keeps them by, so a target
 * repository's ticket never is one. A Brewery sub-issue carries the sub-order label, which tells
 * it from an issue that only shares its number.
 */
export const isSubOrder = (
  state: State,
  ticket: OrderRef,
  labels: readonly string[],
  brewery: string,
): boolean => {
  const entry = state.subOrders.get(ticket.issue);
  if (entry === undefined || entry.cancelled || ticket.repo !== undefined) return false;
  return sameRepo(entry.repo, brewery) || labels.some((label) => same(label, SUB_ORDER));
};

const RUNS: ReadonlySet<Lane['kind']> = new Set(['ordered', 'brewing', 'conditioning']);

/**
 * The tickets `batch` brews an order of: its own, for a claimed issue its Brewery issue too, and
 * for a sub-order its order's.
 */
const ticketsOf = (state: State, batch: Batch): string[] => {
  const own = orderKey(batch);
  if (batch.repo !== undefined) {
    const opened = breweryIssueOf(state, batch);
    return opened === undefined ? [own] : [own, orderKey({ issue: opened })];
  }
  const parent = state.subOrders.get(batch.issue)?.order;
  if (parent === undefined) return [own];
  const claimed = claimOfOrder(state, parent);
  return [own, orderKey({ issue: parent }), ...(claimed ? [orderKey(claimed)] : [])];
};

/**
 * `ticket` by each name an order of it may have: an alias may name the Brewery `brewery` itself,
 * whose issue has an order by its number alone, and one claimed by that alias by its repository.
 */
export const namesOf = (ticket: OrderRef, brewery: string | undefined): OrderRef[] => {
  const { issue, repo } = ticket;
  const own = brewery !== undefined && (repo === undefined || sameRepo(repo, brewery));
  return own ? [{ issue }, { issue, repo: brewery }] : [ticket];
};

/** A batch of an order of `ticket` that runs now, if one does; none of those `idle` says. */
export const runningBatch = (
  state: State,
  ticket: OrderRef,
  idle: (batch: Batch) => boolean = () => false,
): Batch | undefined =>
  [...state.batches.values()].find(
    (batch) =>
      RUNS.has(batch.lane.kind) &&
      ticketsOf(state, batch).includes(orderKey(ticket)) &&
      !idle(batch),
  );

/**
 * Whether `ticket` is ordered: something of its order is left to do. A claim's Brewery issue stands
 * for the claimed issue's order, and its batches are read too.
 */
export const isOrdered = (state: State, ticket: OrderRef): boolean => {
  const key = orderKey(ticket);
  const order = ticket.repo === undefined ? orderRefOf(state, ticket.issue) : ticket;
  return (
    !orderOver(state, orderKey(order)) ||
    [...state.batches.values()].some(
      (batch) => !brewedOut(batch) && ticketsOf(state, batch).includes(key),
    )
  );
};

/** Whether `ticket` is a sub-order no batch has started yet. */
export const waitsItsTurn = (
  state: State,
  ticket: OrderRef,
  labels: readonly string[],
  brewery: string,
): boolean => {
  const entry = state.subOrders.get(ticket.issue);
  return (
    isSubOrder(state, ticket, labels, brewery) &&
    entry?.batchIds.length === 0 &&
    entry.merged === undefined &&
    entry.dropped === undefined
  );
};

/**
 * Whether a discussion's comment asks the engineer first: where anyone may read it, or may as far
 * as GitHub said, and on a Brewery issue about a target repository, whose code the session read.
 */
export const commentAsks = (visibility: Visibility, namesTarget: boolean): boolean =>
  visibility === 'public' || visibility === 'unknown' || namesTarget;
