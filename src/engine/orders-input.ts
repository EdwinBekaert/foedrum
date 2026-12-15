// The `orders` input of a brewer that judges an order against the others: the Brewery's other
// claimed orders of the same target repository, built from the fold and the live text of each
// target issue that passed the sanitize check (ADR 1729), with no model.

import type { Batch, State } from './fold.ts';
import type { OrderPartText } from './order-secrets.ts';

/** The text a brewer reads as its `orders` input. */
export interface OrdersInput {
  text: string;
}

/** The most of an order's body its entry holds, in UTF-8 bytes. */
export const MAX_ORDER_BODY_BYTES = 1024;

/** The most the whole list holds, in UTF-8 bytes. */
export const MAX_ORDERS_BYTES = 64 * 1024;

/** How long an ended order stays in the list, in days. */
export const ORDER_ENDED_DAYS = 30;

/**
 * The latest batch of each other claimed target issue of `batch`'s repository that is live or
 * ended in the last `ORDER_ENDED_DAYS` days before `now` (ms since the epoch), the one whose
 * issue text the list reads, older ones first. None for a batch that is no claimed order.
 */
export const ordersListed = (_state: State, _batch: Batch, _now: number): readonly Batch[] => {
  throw new Error('not implemented');
};

/**
 * The list of `ordersListed`, one entry each: its Brewery issue, its target issue, title, body cut
 * to `MAX_ORDER_BODY_BYTES`, lane and pull requests, the whole within `MAX_ORDERS_BYTES`.
 * `issueOf` gives the issue part of an order's target issue as it reads now, none when it has none;
 * only text that passed the check, as `checkedPartsOf` records it, is shown. Undefined for a batch
 * that is no claimed order.
 */
export const ordersInput = (
  _state: State,
  _batch: Batch,
  _now: number,
  _issueOf: (order: Batch) => OrderPartText | undefined,
): OrdersInput | undefined => {
  throw new Error('not implemented');
};
