// What a stocktake batch records in the ledger at its first attempt, apart from the
// stocktake's other rules so that the code that finds a batch's repository can read it without
// loading them.

import { type BatchEffectKey, CommitSha } from '../schemas/store.ts';
import { z } from '../schemas/zod.ts';
import { effectKey } from './effect-key.ts';
import type { State } from './fold.ts';
import type { ReportFinding } from './stocktake.ts';

/** The general stocktake recipe, the one a caller that names none means. */
export const STOCKTAKE_RECIPE = 'stocktake';

/** A finding as the findings file holds it and as the batch records it. */
export const FiledFinding: z.ZodType<ReportFinding> = z.object({
  // The stocktake recipe that found it: stocktakes of one repository share the findings file.
  recipe: z.string().min(1),
  step: z.string().min(1),
  lens: z.string().min(1),
  file: z.string().min(1),
  line: z.int().positive(),
  severity: z.enum(['blocker', 'major', 'minor']),
  what: z.string(),
  example: z.string(),
  confidence: z.number().min(0).max(1),
  refuted: z.boolean(),
  fixed: z.boolean(),
  reason: z.string(),
  needsValidation: z.string().min(1).exactOptional(),
});

/** A Stocktaker step by its id, with the lens it reads through: several steps may share a lens. */
const StockStep = z.strictObject({
  step: z.string().min(1),
  lens: z.string().min(1),
  // Set where the last stocktake did not run the step, so it gets no list of changed files to keep to.
  inFull: z.literal(true).exactOptional(),
});
export type StockStep = z.infer<typeof StockStep>;

/**
 * The repository the batch's order names, the commit every step reads, the Stocktaker steps it runs,
 * and the last stocktake of the repository it rechecks: its commit in full and the findings
 * still open, or null when there was none.
 */
export const StocktakeRecorded = z.strictObject({
  repo: z.string().min(1),
  commit: CommitSha,
  steps: z.array(StockStep).min(1),
  earlier: z.strictObject({ commit: CommitSha, findings: z.array(FiledFinding) }).nullable(),
});
export type StocktakeRecorded = z.infer<typeof StocktakeRecorded>;

/** The ledger key of what the batch `batchId` recorded as a batch of `recipe`. */
export const recordedKey = (batchId: string, recipe = STOCKTAKE_RECIPE): BatchEffectKey => ({
  batchId,
  effect: `stocktaken.${recipe}`,
});

/**
 * What the batch recorded at its first attempt as a batch of `name`, its own recipe when not given,
 * or `undefined` before, or once a person moved the batch to another recipe: the attempts of that
 * recipe read no recorded commit.
 */
export const recordedStocktake = (
  state: State,
  batchId: string,
  name = state.batches.get(batchId)?.recipe?.name,
): StocktakeRecorded | undefined => {
  if (name === undefined) return undefined;
  const read = StocktakeRecorded.safeParse(
    state.effects.get(effectKey.encode(recordedKey(batchId, name))),
  );
  return read.success ? read.data : undefined;
};

/**
 * The earlier stocktake the batch recorded at its first attempt: the commit of the last
 * stocktake of the repository, in full as the repository's clone resolved it, and the findings that
 * were still open. `undefined` when there was none to recheck, or the batch is of another recipe.
 */
export interface EarlierRecorded {
  commit: string;
  findings: ReportFinding[];
}

/** What the batch recorded of the earlier stocktake, read as `recordedStocktake` reads the rest. */
export const earlierRecorded = (state: State, batchId: string): EarlierRecorded | undefined =>
  recordedStocktake(state, batchId)?.earlier ?? undefined;

/** The id of the sceptic's step. */
export const REFUTE_STEP = 'refute';
