// A Brewery's cap on the check steps that run at once: `checkConcurrency` in foedrum.jsonc. Counted
// from the folded state across every batch, so each driver and the status board read the same
// count; brewer steps and actions are not counted and never wait for it, but a brewer's own test
// run takes a slot. The check of an open pull request's merged tree takes a slot too
// (docs/design/intake/limits.md).

import type { AttemptRef } from './attempt-key.ts';
import { attemptsUnderWay, type Batch, pauseOf, runningAttempt, type State } from './fold.ts';
import { waitsForOpenSlot } from './limits.ts';
import type { Recipes } from './recipes.ts';
import { askedOf, type Repositories } from './shelf.ts';

/** The cap, and which steps it counts. */
export interface CheckSlots {
  cap: number;
  /** The Brewery's open-order limit: an order that waits for one of its slots starts no check. */
  openOrders: number;
  /**
   * Whether `stepId` of `batch` in `state` is a check step under the recipe its attempt runs: the
   * running one, or `attempt`, as each prove attempt of a step has the brewer of the attempt it
   * proves.
   */
  isCheck: (batch: Batch, stepId: string, attempt?: number, state?: State) => boolean;
  /** The time, where a record of a merged tree's check may lapse at its deadline. */
  now?: () => Date;
  /**
   * Whether a driver would start a scheduled check, where the reader cannot count what the driver
   * does (`foedrum status`); none counts every check as one it starts.
   */
  starts?: Starts;
  /**
   * The cap foedrum.jsonc names now when the serve that runs counts under another (`cap`), or
   * `none` when it names no cap now: serve takes it at its next tick.
   */
  nextCap?: number | 'none';
  /** How many brewer test runs hold a slot now (`testRunsHeld`); none counts no run. */
  testRuns?: number;
}

/**
 * Whether a brewer's own test run may start now: the cap leaves a slot after the check attempts,
 * merged-tree checks and other brewer test runs that hold one; always without a cap.
 */
export const mayStartTestRun = (state: State, slots: CheckSlots | undefined): boolean =>
  slots === undefined || runningChecks(state, slots) < slots.cap;

/**
 * The slots of a cap of `cap` check steps over `recipes`, under the open-order limit `openOrders`;
 * none without a cap. `alsoTakes` names the other steps whose attempts run the repository's tests,
 * a Brett step's mutants. `now` is the time a record of a merged tree's check lapses by; none
 * keeps every record.
 */
export const checkSlots = (
  recipes: Recipes,
  cap: number | undefined,
  openOrders: number = Number.POSITIVE_INFINITY,
  alsoTakes: (ref: AttemptRef) => boolean = () => false,
  now?: () => Date,
  repositories?: Repositories,
): CheckSlots | undefined => {
  if (cap === undefined) return undefined;
  return {
    cap,
    openOrders,
    ...(now === undefined ? {} : { now }),
    isCheck: (batch, stepId, n, state) => {
      const step = batch.steps.get(stepId);
      const attempt = n === undefined ? step && runningAttempt(step) : step?.attempts.get(n);
      // The recipe the attempt was scheduled under, which a later choice does not change.
      const name = attempt?.recipe ?? batch.recipe?.name;
      const asked = askedOf(state, batch.id, repositories);
      const recipe = name === undefined ? undefined : recipes.find(name, asked);
      return (
        (recipe?.has(stepId) === true && recipe.check(stepId)) ||
        (attempt !== undefined &&
          alsoTakes({ batchId: batch.id, stepId, attempt: attempt.attempt }))
      );
    },
  };
};

// No recipe step has this id: a step id is path-safe, and this one holds a space.
const MERGED_TREE_STEP = 'merged tree';

/** The reference under which the check of `batchId`'s merged tree waits for a check slot. */
export const mergedTreeRef = (batchId: string): AttemptRef => ({
  batchId,
  stepId: MERGED_TREE_STEP,
  attempt: 1,
});

/** Whether `ref` is the check of a merged tree, which only serve runs. */
export const isMergedTree = (ref: AttemptRef): boolean => ref.stepId === MERGED_TREE_STEP;

/**
 * The checks of open pull requests' merged trees whose record is in `phase`, each with its
 * deadline. A pull request that ended, or whose batch was cancelled, holds no slot, nor
 * does a record past where it lapses when `slots` reads the time: serve that wrote it is gone by
 * then. It lapses at its deadline, or at its `lapsesAt` when a wait outlasted the record and wrote
 * it again. A batch sent to its fix step keeps a `taken` slot until its run stopped, since a
 * process holds it; its `waits` record counts no more, as no run will take that place.
 */
const mergedTreesIn = (
  state: State,
  slots: CheckSlots,
  phase: 'waits' | 'taken',
): (AttemptRef & { deadlineAt: string })[] =>
  [...state.batches.values()].flatMap((batch) => {
    const { lane, baseCheckSlot } = batch;
    if (lane.kind === 'cancelled' || baseCheckSlot?.phase !== phase) return [];
    const { pullRequest, deadlineAt, lapsesAt = deadlineAt } = baseCheckSlot;
    const held =
      lane.kind === 'on_tap' ? lane.pullRequests.includes(pullRequest) : phase === 'taken';
    const open = held && batch.pullRequestEnds?.[pullRequest] === undefined;
    const lapsed = slots.now !== undefined && Date.parse(lapsesAt) <= slots.now().getTime();
    return open && !lapsed ? [{ ...mergedTreeRef(batch.id), deadlineAt }] : [];
  });

/** The check attempts of brewing batches in `phase`, each with its deadline. */
const stepChecksIn = (
  state: State,
  slots: CheckSlots,
  phase: 'scheduled' | 'started',
): (AttemptRef & { deadlineAt: string })[] =>
  [...state.batches.values()].flatMap((batch) => {
    if (batch.lane.kind !== 'brewing') return [];
    // The check of a paused batch, or of an order that waits for an open-order slot, does not
    // start, so it takes no place among those that wait.
    if (
      phase === 'scheduled' &&
      (pauseOf(state, batch) !== undefined || waitsForOpenSlot(state, batch, slots.openOrders))
    ) {
      return [];
    }
    return [...batch.steps.values()].flatMap((step) =>
      attemptsUnderWay(step)
        .filter(
          (each) => each.phase === phase && slots.isCheck(batch, step.id, each.attempt, state),
        )
        .map(({ attempt, deadlineAt }) => ({
          batchId: batch.id,
          stepId: step.id,
          attempt,
          deadlineAt,
        })),
    );
  });

/** The checks in `phase`, check steps and merged trees alike. */
const checksIn = (
  state: State,
  slots: CheckSlots,
  phase: 'scheduled' | 'started',
): (AttemptRef & { deadlineAt: string })[] => [
  ...stepChecksIn(state, slots, phase),
  ...mergedTreesIn(state, slots, phase === 'started' ? 'taken' : 'waits'),
];

/**
 * How many check-step attempts and merged-tree checks have started and not ended, across every
 * batch, and the brewer test runs that hold a slot.
 */
export const runningChecks = (state: State, slots: CheckSlots): number =>
  checksIn(state, slots, 'started').length + (slots.testRuns ?? 0);

/**
 * Whether a driver would start the scheduled attempt `ref`: it holds its batch with a live lease,
 * or, for a merged tree's check, it is serve.
 */
export type Starts = (ref: AttemptRef) => boolean;

/**
 * The place of the scheduled check attempt `ref` among the checks that wait for a slot, or -1 when
 * it waits for none: the check of a paused batch or of an order that waits for an open-order slot.
 * They wait in the order of their deadlines, and only behind the checks a driver would start, so a
 * batch no driver drives holds no slot back.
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
