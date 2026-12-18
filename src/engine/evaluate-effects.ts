// The ledger's effects of evaluating the text of a mixed change, one set per task tree
// the batch brewed: the files its change touches, the handover of the text, and the wait for the
// evaluation issue. The openPullRequest action and the Brewery's host read the same keys.

import type { BatchEffectKey } from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';

/** The effect that reads which files the change of the task tree at `revision` touches. */
export const changesKey = (batchId: string, revision: string): BatchEffectKey => ({
  batchId,
  effect: `evaluate.changes.${revision}`,
});

/** The effect that hands the text of the task tree at `revision` to an evaluation issue. */
export const evaluateKey = (batchId: string, revision: string): BatchEffectKey => ({
  batchId,
  effect: `evaluate.${revision}`,
});

/** The effect that is applied once the evaluation issue of the task tree at `revision` is closed. */
export const waitKey = (batchId: string, revision: string): BatchEffectKey => ({
  batchId,
  effect: `evaluate.wait.${revision}`,
});

/** What the ledger keeps of the files a change touches: where it starts and ends, and its files. */
export const Changes = z.strictObject({
  /** The commit the change starts from: the base the batch started at or merged last. */
  since: z.string().min(1),
  /** The tip of the task tree. */
  commit: z.string().min(1),
  files: z.array(z.string().min(1)),
  /** The text files among them that need the code of this change; left out when there are none. */
  needing: z.array(z.string().min(1)).exactOptional(),
});
export type Changes = z.infer<typeof Changes>;

/** What the ledger keeps of a handover: the evaluation issue's number. */
export const Evaluated = z.strictObject({ issue: z.int().positive() });
export type Evaluated = z.infer<typeof Evaluated>;
