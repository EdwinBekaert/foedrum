// The changes of a ticket's title and text that a discussion's rewrite made, which the engineer
// approved in the permission prompt. gh's login makes them, so only their times tell them from
// another change under that login. Pure, and apart from talk.ts so the fold can read it.

import { OrderRef } from '../schemas/events.ts';
import { z } from '../schemas/zod.ts';

const RewriteEdit = z.strictObject({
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

/** A filter of the changes GitHub tells of one `what`: those no rewrite among `edits` made. */
export const notRewrites =
  (edits: readonly RewriteEdit[] = [], what: RewriteEdit['what']) =>
  ({ by, at }: { by: string | undefined; at: string }): boolean =>
    !edits.some((edit) => edit.what === what && edit.by === by && edit.at === at);
