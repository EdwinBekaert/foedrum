// What the ledger keeps of a small fix, each an effect of its batch: `fix.<n>` its order, then
// `fix.<n>.try.<t>`, `.change.<t>` and `.answer.<t>` of each try, and `fix.<n>.end`.

import { CommitSha, PushResult } from './store.ts';
import { z } from './zod.ts';

const Filled = z.string().min(1);

export const FixOrder = z.strictObject({
  pullRequest: Filled,
  head: CommitSha,
  brewer: Filled,
  order: Filled,
});

/**
 * The commit a try made, and as `patch` each commit up to it with its message and diff, which wait
 * for an answer; `found` is what a merge brief names of the whole change up to it, absent where the
 * batch records no start.
 */
export const FixChange = z.strictObject({
  commit: CommitSha,
  patch: Filled,
  found: PushResult.pick({ sensitive: true, look: true, size: true }).optional(),
});

/** The answer to a try's change: with no `why`, it is approved. */
export const FixAnswer = z.strictObject({ commit: CommitSha, why: Filled.optional() });

/** `pushed`: `commit` sits on the head of the batch's `round`th push in `repo`. */
export const FixEnd = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('pushed'),
    repo: Filled,
    round: z.int().positive(),
    commit: CommitSha,
  }),
  z.strictObject({ kind: z.literal('unpushed'), why: Filled }),
]);
export type FixEnd = z.infer<typeof FixEnd>;
