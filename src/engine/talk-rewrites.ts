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

/** What the ledger keeps of a rewrite. */
export const Rewrite = z.strictObject({
  talk: z.literal('rewrite'),
  order: OrderRef,
  edits: z.array(RewriteEdit),
});
export type Rewrite = z.infer<typeof Rewrite>;

/** What the fold reads of a rewrite or a size in the ledger: the ticket, and the changes made. */
export const ApprovedEdits = z.object({ order: OrderRef, edits: z.array(RewriteEdit) });
export type ApprovedEdits = z.infer<typeof ApprovedEdits>;

type Changes = Pick<OrderActivity, 'renamed' | 'edited'>;

/** The changes `login` made between two reads of a ticket's. */
export const editsBetween = (before: Changes, after: Changes, login: string): RewriteEdit[] => {
  const added = (what: RewriteEdit['what'], now: Changes['edited'], then: Changes['edited']) =>
    now.flatMap(({ by, at }) =>
      by !== undefined && same(by, login) && !then.some((old) => old.by === by && old.at === at)
        ? [{ what, by, at }]
        : [],
    );
  return [
    ...added('title', after.renamed, before.renamed),
    ...added('body', after.edited, before.edited),
  ];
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
