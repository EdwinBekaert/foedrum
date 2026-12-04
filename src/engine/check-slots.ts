// A Brewery's cap on the check steps that run at once (ADR 0526): `checkConcurrency` in
// foedrum.jsonc. Counted from the folded state across every batch, so each driver and the status
// board read the same count; brewer steps and actions are not counted and never wait for it.

import type { AttemptRef } from './attempt-key.ts';
import { type Batch, pauseOf, runningAttempt, type State } from './fold.ts';
import { waitsForOpenSlot } from './limits.ts';
import type { Recipes } from './recipes.ts';

/** The cap, and which steps it counts. */
export interface CheckSlots {
  cap: number;
  /** The Brewery's open-order limit (ADR 0217): an order that waits for one of its slots starts no check (ADR 0464). */
  openOrders: number;
  /** Whether `stepId` of `batch` is a check step under the recipe its attempt runs. */
  isCheck: (batch: Batch, stepId: string) => boolean;
}

/**
 * The slots of a cap of `cap` check steps over `recipes`, under the open-order limit `openOrders`;
 * none without a cap. `alsoTakes` names the other steps whose attempts run the repository's tests,
 * a Brett step's mutants (ADR 0526).
 */
export const checkSlots = (
  recipes: Recipes,
  cap: number | undefined,
  openOrders: number = Number.POSITIVE_INFINITY,
  alsoTakes: (batch: Batch, stepId: string) => boolean = () => false,
): CheckSlots | undefined => {
  if (cap === undefined) return undefined;
  return {
    cap,
    openOrders,
    isCheck: (batch, stepId) => {
      const step = batch.steps.get(stepId);
      // The recipe the attempt was scheduled under, which a later choice does not change (ADR 0260).
      const name =
        (step === undefined ? undefined : runningAttempt(step)?.recipe) ?? batch.recipe?.name;
      const recipe = name === undefined ? undefined : recipes.find(name);
      return (recipe?.has(stepId) === true && recipe.check(stepId)) || alsoTakes(batch, stepId);
    },
  };
};

/** The reference under which the check of `batchId`'s merged tree waits for a check slot (ADR 0539). */
export const mergedTreeRef = (_batchId: string): AttemptRef => {
  throw new Error('not implemented');
};

/** The check attempts of brewing batches in `phase`, each with its deadline. */
const checksIn = (
  state: State,
  slots: CheckSlots,
  phase: 'scheduled' | 'started',
): (AttemptRef & { deadlineAt: string })[] =>
  [...state.batches.values()].flatMap((batch) => {
    if (batch.lane.kind !== 'brewing') return [];
    // The check of a paused batch, or of an order that waits for an open-order slot, does not
    // start, so it takes no place among those that wait (ADR 0202, ADR 0464).
    if (
      phase === 'scheduled' &&
      (pauseOf(state, batch) !== undefined || waitsForOpenSlot(state, batch, slots.openOrders))
    ) {
      return [];
    }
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
 * Whether a driver would start the scheduled attempt `ref`: it holds its batch with a live
 * lease, and no closed usage window holds its brewer.
 */
export type Starts = (ref: AttemptRef) => boolean;

/**
 * The place of the scheduled check attempt `ref` among the checks that wait for a slot, or -1 when
 * it waits for none: the check of a paused batch or of an order that waits for an open-order slot.
 * They wait in the order of their deadlines, and only behind the checks a driver would start, so a
 * batch no driver drives, or a Brett step a closed usage window holds, holds no slot back.
 */
const placeOf = (state: State, slots: CheckSlots, ref: AttemptRef, starts: Starts): number => {
  // Sorted by deadline; the batches' order breaks a tie, as the drive meets them.
  const waiting = checksIn(state, slots, 'scheduled')
    .filter((check) => sameAttempt(check, ref) || starts(check))
    .map((check, order) => ({ check, order }))
    .sort(
      (a, b) =>
        Date.parse(a.check.deadlineAt) - Date.parse(b.check.deadlineAt) || a.order - b.order,
    );
  return waiting.findIndex(({ check }) => sameAttempt(check, ref));
};

const sameAttempt = (a: AttemptRef, b: AttemptRef): boolean =>
  a.batchId === b.batchId && a.stepId === b.stepId && a.attempt === b.attempt;

/**
 * Whether the scheduled check attempt `ref` waits for a slot: the cap is full, or the checks that
 * wait before it take the slots that are free. Every check counts as one a driver starts by default.
 */
export const waitsForSlot = (
  state: State,
  slots: CheckSlots,
  ref: AttemptRef,
  starts: Starts = () => true,
): boolean => {
  const place = placeOf(state, slots, ref, starts);
  return place !== -1 && place >= slots.cap - runningChecks(state, slots);
};

/** Whether the scheduled check attempt `ref` is among the checks that wait for a slot. */
export const queuedForSlot = (
  state: State,
  slots: CheckSlots,
  ref: AttemptRef,
  starts: Starts = () => true,
): boolean => placeOf(state, slots, ref, starts) !== -1;
