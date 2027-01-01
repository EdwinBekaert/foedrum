// The changes of a ticket's title and text that `talk rewrite` or `ticket rewrite` made, which the
// engineer approved in the permission prompt, and those of `ticket size`, which writes one sentence
// of Foedrum's. gh's login makes them, so only their times tell them from another change under that
// login. Pure, and apart from talk.ts so the fold can read it.

import { OrderRef } from '../schemas/events.ts';
import { z } from '../schemas/zod.ts';
import { same } from './issue-claims.ts';
import type { OrderActivity } from './order-changes.ts';

export const RewriteEdit = z.strictObject({
  what: z.enum(['title', 'body']),
  by: z.string(),
  at: z.string(),
});
export type RewriteEdit = z.infer<typeof RewriteEdit>;

/**
 * The Brewery's `owner/name`, which a ticket of its own is kept with: an alias may name the Brewery
 * too, and `namesOf` then finds an order of the ticket by either name.
 */
export const OfBrewery = z.string().optional();

/** What the ledger keeps of a rewrite. */
export const Rewrite = z.strictObject({
  talk: z.literal('rewrite'),
  order: OrderRef,
  edits: z.array(RewriteEdit),
  brewery: OfBrewery,
});
export type Rewrite = z.infer<typeof Rewrite>;

/** What the fold reads of a rewrite or a size in the ledger: the ticket, and the changes made. */
export const ApprovedEdits = z.object({
  order: OrderRef,
  edits: z.array(RewriteEdit),
  brewery: OfBrewery,
});
export type ApprovedEdits = z.infer<typeof ApprovedEdits>;

type Changes = Pick<OrderActivity, 'renamed' | 'edited'>;

/**
 * The changes `login` made between two reads of a ticket's, of which it `wrote` these. Throws when
 * GitHub does not list each yet: one left out would count as nobody's approved change.
 */
export const editsBetween = (
  before: Changes,
  after: Changes,
  login: string,
  wrote: readonly RewriteEdit['what'][],
): RewriteEdit[] => {
  const added = (what: RewriteEdit['what'], now: Changes['edited'], then: Changes['edited']) =>
    now.flatMap(({ by, at }) =>
      by !== undefined && same(by, login) && !then.some((old) => old.by === by && old.at === at)
        ? [{ what, by, at }]
        : [],
    );
  const edits = [
    ...added('title', after.renamed, before.renamed),
    ...added('body', after.edited, before.edited),
  ];
  if (wrote.every((each) => edits.some(({ what }) => what === each))) return edits;
  throw new Error('GitHub does not list it as a new change yet');
};

/** A filter of the changes GitHub tells of one `what`: those none of `edits` is. */
export const notRewrites =
  (edits: readonly RewriteEdit[] = [], what: RewriteEdit['what']) =>
  ({ by, at }: { by: string | undefined; at: string }): boolean =>
    !edits.some((edit) => edit.what === what && edit.by === by && edit.at === at);

/** `activity` without the changes of the title and body among `edits`. */
export const withoutRewrites = <T extends Changes>(
  activity: T,
  edits: readonly RewriteEdit[] | undefined,
): T => ({
  ...activity,
  renamed: activity.renamed.filter(notRewrites(edits, 'title')),
  edited: activity.edited.filter(notRewrites(edits, 'body')),
});
