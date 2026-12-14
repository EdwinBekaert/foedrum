// A merge of the batch's base the ledger recorded, as the plan names it for the count of an
// attempt's commits: the base tip the engine merged and the commit it made.

import type { BaseMerge } from '../../src/workspace/attempt-commits-git.ts';

/** The merge of the base tip `base` that made the commit `merged`. */
export const baseMerge = (base: string, merged: string): BaseMerge => ({ base, merged });
