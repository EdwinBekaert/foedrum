// What the ledger keeps of the commands on issues, under a batch id of its own. Pure.

import { createHash } from 'node:crypto';
import { OrderRef } from '../schemas/events.ts';
import { type BatchEffectKey, ISSUE_LEDGER } from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';
import { namesOf } from './claim-order-of.ts';
import { orderKey, type State } from './fold.ts';
import { OfBrewery, RewriteEdit } from './talk-rewrites.ts';

/** An issue a command opened, with the issues grouped into it: none for a filed one. */
export const OpenedTicket = z.strictObject({
  ticket: OrderRef,
  originals: z.array(z.int().positive()),
  /** Of a ticket filed with `--missed-in`: it, and the pull request it names, each `owner/name#n`. */
  miss: z.strictObject({ ticket: z.string(), missed: z.string() }).optional(),
  brewery: OfBrewery,
});

/** What a label or a close keeps: the issue. */
export const OnIssue = z.strictObject({ order: OrderRef });

/**
 * What `ticket size` and `ticket milestone` keep: the old value and the new, and of a size the edit
 * it made of the text, which counts as approved; none where GitHub did not tell of it.
 */
export const TicketChange = z.strictObject({
  change: z.enum(['size', 'milestone']),
  order: OrderRef,
  was: z.string().nullable(),
  now: z.string(),
  edits: z.array(RewriteEdit).optional(),
  brewery: OfBrewery,
});
export type TicketChange = z.infer<typeof TicketChange>;

/** What `milestone close` keeps: the milestone, and each repository it was closed in. */
export const MilestoneClose = z.strictObject({
  close: z.string(),
  repositories: z.array(z.string()),
});
export type MilestoneClose = z.infer<typeof MilestoneClose>;

/** The key of a `kind` command on what `of` names, so the same command finds what it did. */
export const issueKey = (kind: string, ...of: readonly unknown[]): BatchEffectKey => ({
  batchId: ISSUE_LEDGER,
  effect: `${kind}.${createHash('sha256').update(JSON.stringify(of)).digest('hex')}`,
});

const OF_ISSUES = `["${ISSUE_LEDGER}",`;

const ofTickets = (state: State) =>
  [...state.effects].flatMap(([key, result]) => {
    if (!key.startsWith(OF_ISSUES)) return [];
    const found = OpenedTicket.safeParse(result);
    return found.success ? [found.data] : [];
  });

/** The tickets Foedrum filed as a miss of a review: each ticket and pull request, in lower case. */
export const filedMisses = (state: State): ReadonlySet<string> =>
  new Set(
    ofTickets(state).flatMap(({ miss }) =>
      miss === undefined ? [] : [`${miss.ticket} ${miss.missed}`.toLowerCase()],
    ),
  );

/**
 * The issues the commands opened, by `orderKey` of each of their names, each with the issues grouped
 * into it that no later ticket took over.
 */
export const openedTickets = (state: State): ReadonlyMap<string, readonly number[]> => {
  const opened = ofTickets(state).flatMap(({ ticket, originals, brewery }) =>
    namesOf(ticket, brewery).map((name) => ({ ticket: name, originals })),
  );
  // The ledger holds the tickets in the order they were kept, so the latest to name an issue wins.
  const holders = new Map(
    opened.flatMap(({ ticket, originals }) =>
      originals.map((issue) => [orderKey({ ...ticket, issue }), ticket.issue] as const),
    ),
  );
  return new Map(
    opened.map(({ ticket, originals }) => [
      orderKey(ticket),
      originals.filter((issue) => holders.get(orderKey({ ...ticket, issue })) === ticket.issue),
    ]),
  );
};
