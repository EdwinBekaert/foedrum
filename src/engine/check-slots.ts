// A Brewery's cap on the check steps that run at once (ADR 0526): `checkConcurrency` in
// foedrum.jsonc. Counted from the folded state across every batch, so each driver and the status
// board read the same count; brewer steps and actions are not counted and never wait for it.

import type { AttemptRef } from './attempt-key.ts';
import type { Batch, State } from './fold.ts';
import type { Recipes } from './recipes.ts';

/** The cap, and which steps it counts. */
export interface CheckSlots {
  cap: number;
  /** Whether `stepId` of `batch` is a check step under the recipe its attempt runs. */
  isCheck: (batch: Batch, stepId: string) => boolean;
}

/** The slots of a cap of `cap` check steps over `recipes`; none without a cap. */
export const checkSlots = (_recipes: Recipes, _cap: number | undefined): CheckSlots | undefined => {
  throw new Error('not implemented');
};

/** How many check-step attempts have started and not ended, across every batch. */
export const runningChecks = (_state: State, _slots: CheckSlots): number => {
  throw new Error('not implemented');
};

/**
 * Whether the scheduled check attempt `ref` waits for a slot: the cap is full, or the checks that
 * wait before it take the slots that are free.
 */
export const waitsForSlot = (_state: State, _slots: CheckSlots, _ref: AttemptRef): boolean => {
  throw new Error('not implemented');
};
