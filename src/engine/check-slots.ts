// A Brewery's cap on the check steps that run at once (ADR 0526): `checkConcurrency` in
// foedrum.jsonc. Counted from the folded state across every batch, so each driver and the status
// board read the same count; brewer steps and actions are not counted and never wait for it.

import type { AttemptRef } from './attempt-key.ts';
import { type Batch, runningAttempt, type State } from './fold.ts';
import { pauseOf } from './pauses.ts';
import type { Recipes } from './recipes.ts';

/** The cap, and which steps it counts. */
export interface CheckSlots {
  cap: number;
  /** Whether `stepId` of `batch` is a check step under the recipe its attempt runs. */
  isCheck: (batch: Batch, stepId: string) => boolean;
}

/** The slots of a cap of `cap` check steps over `recipes`; none without a cap. */
export const checkSlots = (recipes: Recipes, cap: number | undefined): CheckSlots | undefined => {
  if (cap === undefined) return undefined;
  return {
    cap,
    isCheck: (batch, stepId) => {
      const step = batch.steps.get(stepId);
      // The recipe the attempt was scheduled under, which a later choice does not change (#657).
      const name =
        (step === undefined ? undefined : runningAttempt(step)?.recipe) ?? batch.recipe?.name;
      const recipe = name === undefined ? undefined : recipes.find(name);
      return recipe?.has(stepId) === true && recipe.check(stepId);
    },
  };
};

/** The check attempts of brewing batches in `phase`, each with its deadline. */
const checksIn = (
  state: State,
  slots: CheckSlots,
  phase: 'scheduled' | 'started',
): (AttemptRef & { deadlineAt: string })[] =>
  [...state.batches.values()].flatMap((batch) => {
    if (batch.lane.kind !== 'brewing') return [];
    // A paused batch's check does not start, so it takes no place among those that wait (ADR 0202).
    if (phase === 'scheduled' && pauseOf(state, batch) !== undefined) return [];
    return [...batch.steps.values()].flatMap((step) => {
      const attempt = runningAttempt(step);
      if (attempt?.phase !== phase || !slots.isCheck(batch, step.id)) return [];
      return [
        {
          batchId: batch.id,
          stepId: step.id,
          attempt: attempt.attempt,
          deadlineAt: attempt.deadlineAt,
        },
      ];
    });
  });

/** How many check-step attempts have started and not ended, across every batch. */
export const runningChecks = (state: State, slots: CheckSlots): number =>
  checksIn(state, slots, 'started').length;

/**
 * Whether the scheduled check attempt `ref` waits for a slot: the cap is full, or the checks that
 * wait before it take the slots that are free. They wait in the order of their deadlines, which
 * under a cap are the ones they were scheduled with, so the check scheduled first starts first.
 */
export const waitsForSlot = (state: State, slots: CheckSlots, ref: AttemptRef): boolean => {
  const free = slots.cap - runningChecks(state, slots);
  if (free <= 0) return true;
  // Sorted by deadline; the batches' order breaks a tie, as the drive meets them.
  const waiting = checksIn(state, slots, 'scheduled')
    .map((check, order) => ({ check, order }))
    .sort(
      (a, b) =>
        Date.parse(a.check.deadlineAt) - Date.parse(b.check.deadlineAt) || a.order - b.order,
    );
  const place = waiting.findIndex(
    ({ check }) =>
      check.batchId === ref.batchId && check.stepId === ref.stepId && check.attempt === ref.attempt,
  );
  return place === -1 || place >= free;
};
