// What a stocktake batch records in the ledger at its first attempt (ADR 1888), apart from the
// stocktake's other rules so that the code that finds a batch's repository can read it without
// loading them.

import { type BatchEffectKey, CommitSha } from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';
import { effectKey } from './effect-key.ts';
import type { State } from './fold.ts';

/** The recipe whose batches record it. */
export const STOCKTAKE_RECIPE = 'stocktake';

/**
 * The repository the batch's order names, the commit every step reads, and the lenses it runs. A
 * lens step's id is its lens's name.
 */
export const StocktakeRecorded = z.strictObject({
  repo: z.string().min(1),
  commit: CommitSha,
  lenses: z.array(z.string().min(1)).min(1),
});
export type StocktakeRecorded = z.infer<typeof StocktakeRecorded>;

/** The ledger key of what the batch `batchId` recorded. */
export const recordedKey = (batchId: string): BatchEffectKey => ({
  batchId,
  effect: STOCKTAKE_RECIPE,
});

/**
 * What the batch recorded at its first attempt, or `undefined` before, or once a person moved the
 * batch to another recipe: the attempts of that recipe read no recorded commit.
 */
export const recordedStocktake = (state: State, batchId: string): StocktakeRecorded | undefined => {
  if (state.batches.get(batchId)?.recipe?.name !== STOCKTAKE_RECIPE) return undefined;
  const read = StocktakeRecorded.safeParse(
    state.effects.get(effectKey.encode(recordedKey(batchId))),
  );
  return read.success ? read.data : undefined;
};

/** The id of the step that runs `lens`. */
export const stepOfLens = (lens: string): string => lens.replace(/^diff\//, '');
