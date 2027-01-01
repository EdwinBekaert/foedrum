// What a discussion and `foedrum not-now` decide from a ticket and the event log
// (docs/design/humans/barkeeper.md). Pure.

import { createHash } from 'node:crypto';
import { OrderRef } from '../schemas/events.ts';
import { ISSUE_LEDGER } from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';
import { effectMarker } from './claim-effects.ts';
import { claimOfOrder } from './claim-order-of.ts';
import { effectKey } from './effect-key.ts';
import { type Batch, type Lane, orderKey, type State } from './fold.ts';
import { same } from './issue-claims.ts';
import { SUB_ORDER } from './plan-issues.ts';
import type { Visibility } from './sibling-pull-requests.ts';
import { sameRepo } from './task-tree.ts';

/** The label of a ticket that waits for a talk. */
export const TALK_LABEL = 'discuss first';

/** The key in the marker of every comment a discussion posts: it is the Barkeeper's. */
export const talkKey = (): string =>
  effectKey.encode({ batchId: ISSUE_LEDGER, effect: 'talk.comment' });

/** Whether a comment's `body` ends as a discussion ends its comments. */
export const isTalkComment = (body: string): boolean =>
  body.trimEnd().endsWith(effectMarker(talkKey()));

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

/** What the ledger keeps of a not now. */
export const NotNow = z.strictObject({
  talk: z.literal('not-now'),
  order: OrderRef,
  mark: z.string(),
});
export type NotNow = z.infer<typeof NotNow>;

/** The latest not now of each ticket, in the order they were first recorded. */
export const notNows = (state: State): NotNow[] => {
  const latest = new Map<string, NotNow>();
  for (const result of state.effects.values()) {
    const found = NotNow.safeParse(result);
    if (found.success) latest.set(orderKey(found.data.order), found.data);
  }
  return [...latest.values()];
};

/**
 * Whether `ticket`, of the Brewery `brewery` when it names no repository, is a sub-order of an
 * approved plan. A Brewery sub-issue carries the sub-order label, which tells it from an issue
 * that only shares its number.
 */
export const isSubOrder = (
  state: State,
  ticket: OrderRef,
  labels: readonly string[],
  brewery: string,
): boolean => {
  const entry = state.subOrders.get(ticket.issue);
  if (entry === undefined || entry.cancelled) return false;
  if (ticket.repo !== undefined) return sameRepo(entry.repo, ticket.repo);
  return sameRepo(entry.repo, brewery) || labels.some((label) => same(label, SUB_ORDER));
};

const RUNS: ReadonlySet<Lane['kind']> = new Set(['ordered', 'brewing', 'conditioning']);

/** The tickets `batch` brews an order of: its own, and for a sub-order its order's too. */
const ticketsOf = (state: State, batch: Batch): string[] => {
  const own = orderKey(batch);
  const parent = batch.repo === undefined ? state.subOrders.get(batch.issue)?.order : undefined;
  if (parent === undefined) return [own];
  const claimed = claimOfOrder(state, parent);
  return [own, orderKey({ issue: parent }), ...(claimed ? [orderKey(claimed)] : [])];
};

/** A batch of an order of `ticket` that runs now, if one does. */
export const runningBatch = (state: State, ticket: OrderRef): Batch | undefined =>
  [...state.batches.values()].find(
    (batch) => RUNS.has(batch.lane.kind) && ticketsOf(state, batch).includes(orderKey(ticket)),
  );

/**
 * Whether a discussion's comment asks the engineer first: where anyone may read it, or may as far
 * as GitHub said, and on a Brewery issue about a target repository, whose code the session read.
 */
export const commentAsks = (visibility: Visibility, namesTarget: boolean): boolean =>
  visibility === 'public' || visibility === 'unknown' || namesTarget;
