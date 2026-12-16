// The `orders` input of a brewer that judges an order against the others: the Brewery's other
// claimed orders of the same target repository, built from the fold and the live text of each
// target issue that passed the sanitize check (ADR 1729), with no model.

import { bounded, indented } from '../brewers/input-text.ts';
import { breweryIssueOf } from './claim-order-of.ts';
import { type Batch, batchEnded, type State } from './fold.ts';
import { same } from './issue-claims.ts';
import { pullRequestsOf } from './open-pull-requests-input.ts';
import { checkedPartsOf, type OrderPartText, unchecked } from './order-secrets.ts';

/** The text a brewer reads as its `orders` input. */
export interface OrdersInput {
  text: string;
}

/** The most of an order's body its entry holds, in UTF-8 bytes. */
const MAX_ORDER_BODY_BYTES = 1024;

/** The most the whole list holds, in UTF-8 bytes. */
const MAX_ORDERS_BYTES = 64 * 1024;

/** How long an ended order stays in the list, in days. */
const ORDER_ENDED_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** A report a person closed by its verdict is on tap with no pull request, which `batchEnded` never counts. */
const closedByVerdict = (batch: Batch): boolean =>
  batch.lane.kind === 'on_tap' && batch.closed !== undefined;

/** When `batch` ended: the time it last stopped, for a cancel or a closed report, else its latest pull request's end. */
const endedAt = (batch: Batch): string | undefined =>
  batch.lane.kind === 'cancelled' || closedByVerdict(batch)
    ? batch.stoppedAt
    : batch.pullRequestEndedAt;

/**
 * The latest batch of each other claimed target issue of `batch`'s repository that is live or
 * ended in the last `ORDER_ENDED_DAYS` days before `now` (ms since the epoch), the one whose
 * issue text the list reads, older ones first. None for a batch that is no claimed order.
 */
export const ordersListed = (state: State, batch: Batch, now: number): readonly Batch[] => {
  const { repo } = batch;
  if (repo === undefined) return [];
  // A later batch of an order replaces the one before it and keeps its place.
  const latest = new Map<number, Batch>();
  for (const other of state.batches.values()) {
    if (other.repo !== undefined && same(other.repo, repo) && other.issue !== batch.issue) {
      latest.set(other.issue, other);
    }
  }
  return [...latest.values()].filter((order) => {
    if (!batchEnded(order) && !closedByVerdict(order)) return true;
    const at = endedAt(order);
    return at !== undefined && now - Date.parse(at) <= ORDER_ENDED_DAYS * DAY_MS;
  });
};

/**
 * The list of `ordersListed`, one entry each: its Brewery issue, its target issue, lane and pull
 * requests, and its title and body cut to `MAX_ORDER_BODY_BYTES`, the whole within `MAX_ORDERS_BYTES`.
 * `issueOf` gives the issue part of an order's target issue as it reads now, none when it has none;
 * only text that passed the check, as `checkedPartsOf` records it, is shown. Undefined for a batch
 * that is no claimed order.
 */
export const ordersInput = (
  state: State,
  batch: Batch,
  now: number,
  issueOf: (order: Batch) => OrderPartText | undefined,
): OrdersInput | undefined => {
  const { repo } = batch;
  if (repo === undefined) return undefined;
  const entries = ordersListed(state, batch, now).map((order) => {
    const brewery = breweryIssueOf(state, order);
    const pulls = pullRequestsOf(state, order).map(
      (url) => `${url} (${order.pullRequestEnds?.[url] ?? 'open'})`,
    );
    const lines = [
      `- ${brewery === undefined ? 'No Brewery issue yet' : `Brewery issue #${brewery}`}, ${repo}#${order.issue}, lane ${order.lane.kind}`,
      ...(pulls.length === 0 ? [] : [`  Pull requests: ${pulls.join(', ')}`]),
    ];
    const part = issueOf(order);
    if (
      part === undefined ||
      unchecked([part], checkedPartsOf(state, repo, order.issue)).length > 0
    ) {
      const left =
        '  Title and body: left out, no text of it passed the sanitize check as it reads now';
      return [...lines, left].join('\n');
    }
    // The issue part is its title, a line break and its body.
    const text = part.text.split('\n');
    return [
      ...lines,
      `  Title: ${text.slice(0, 1).join('')}`,
      `  Body:\n${indented(bounded(text.slice(1).join('\n'), MAX_ORDER_BODY_BYTES, 'order body'))}`,
    ].join('\n');
  });
  const heading = `The Brewery's other orders of ${repo}, older ones first:`;
  return { text: bounded([heading, ...entries].join('\n\n'), MAX_ORDERS_BYTES, 'orders input') };
};
