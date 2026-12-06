// How the state machine asks a recipe where a batch goes next (architecture §4.3, ADR 0025).
// The state machine handles every outcome and blocker kind itself; a recipe only answers these
// questions, so recipe files (#52) can change without touching the lifecycle.

import type { ScheduleRoute } from '../schemas/events.ts';
import type { ChosenBy, RecipeType } from '../schemas/recipe.ts';
import type { Batch } from './fold.ts';

/**
 * Why a route sends a batch back: a failed check, findings, or its pull request (ADR 0219), or a
 * conflict with the base, which a recipe's `onConflict` route sends to its own step (ADR 1402).
 */
export type RouteWhy = ScheduleRoute['why'] | 'conflict';

/**
 * What `skip` answers for a step that runs only when a route sends the batch to it, as the Blender's
 * does (ADR 1402): the batch passes it over in the normal order, and a route may still go to it.
 */
export const ONLY_WHEN_SENT = 'it runs only when a route sends the batch to it';

/** A person's choice that schedules a step of its own (ADR 0286). */
export type ChosenOption = ChosenBy;

/**
 * An action step the engine runs itself, never a brewer (brewers-and-recipes §1, ADR 0071): rack's
 * three, and a `gate: "human"` step, whose attempt ends at once and waits for approve (ADR 0383).
 */
export type RecipeAction =
  | 'openPullRequest'
  | 'gate'
  | 'archive'
  | 'deleteArchives'
  | 'deleteTemporary';

/** What a human gate's attempt ends with: no plan, a go to wait for (ADR 0383). */
export const GATE_OUTPUT = { gate: 'human' } as const;

/** What follows a step that succeeded or was skipped. */
export type Continuation =
  | { kind: 'step'; stepId: string }
  /**
   * The recipe is done: the batch goes on tap with these pull requests, and with the one its step
   * `opens` opened, when the recipe has an openPullRequest step that the batch did not skip by its
   * `when` (ADR 0071).
   */
  | { kind: 'done'; pullRequests: readonly string[]; opens?: string };

/**
 * When a running attempt counts as stalled: a hung process, with no line from its stream for
 * `minutes` minutes (brewers-and-recipes §1, ADR 0457).
 */
export interface Stall {
  minutes: number;
}

export interface Recipe {
  /** What kind of work it does: `mash` chooses a recipe or makes a plan, `brew` builds (ADR 0365). */
  readonly type: RecipeType;
  /** How many of its batches may brew at once (ADR 0217); absent when it has no limit of its own. */
  readonly concurrency?: number;
  /** The step a batch starts with. */
  readonly firstStep: string;
  /**
   * Its step ids in the order the recipe lists them, a parallel group's children in its place: what
   * the status comment shows (ADR 0072, ADR 0168).
   */
  readonly steps: readonly string[];
  /** Whether the recipe has a step `stepId`: a parallel group, or a child of one, too. */
  has(stepId: string): boolean;
  /**
   * The children of `stepId`, in the recipe's order, when it is a parallel group, whose attempts
   * run side by side (ADR 0168); `undefined` for any other step.
   */
  children(stepId: string): readonly string[] | undefined;
  /** The parallel group `stepId` is a child of, or `undefined` when it is none's (ADR 0168). */
  group(stepId: string): string | undefined;
  /**
   * Whether the child `stepId` of a parallel group runs again after every round back along the
   * group's findings route, whatever it found (`everyRound`, ADR 0357).
   */
  everyRound(stepId: string): boolean;
  /**
   * Whether `stepId` is an interactive brewer step: its attempts run as a person's session, which
   * only a driver with a terminal opens (ADR 0222).
   */
  interactive(stepId: string): boolean;
  /**
   * Whether the answer to the question of `stepId` chooses the batch's recipe (`chooses: "recipe"`,
   * ADR 0232).
   */
  choosesRecipe(stepId: string): boolean;
  /**
   * The step a person's `option` schedules (`chosenBy`, ADR 0286), or `undefined` when the recipe
   * has none; no step continues to it.
   */
  chosen(option: ChosenOption): string | undefined;
  /** The action `stepId` is, which the engine runs itself; `undefined` for any other step. */
  action(stepId: string): RecipeAction | undefined;
  /** Whether `stepId` is a check step, whose checks the engine runs (ADR 0069). */
  check(stepId: string): boolean;
  /** How old, in milliseconds, what the delete action `stepId` removes is (ADR 0383). */
  olderThan(stepId: string): number | undefined;
  /**
   * Whether an attempt at `stepId` merges the base into its worktree before it runs: the recipe's
   * last check step that expects to pass, when an openPullRequest step follows it (ADR 0164).
   */
  mergesBase(stepId: string): boolean;
  /**
   * Whether `stepId` is the step the recipe's first red proof proves: an attempt at it after its
   * success starts where that success ended, before the later steps' commits (ADR 0358).
   */
  proven(stepId: string): boolean;
  /** How long an attempt at `stepId` may take, in milliseconds. */
  deadlineMs(stepId: string): number;
  /** When an attempt at `stepId` stalls, or `undefined` when it has no stall limit. */
  stall(stepId: string): Stall | undefined;
  /**
   * Why the batch passes `stepId` over when it reaches it: its `when` that is false for `batch`
   * (ADR 0064), or `ONLY_WHEN_SENT` for a step that runs only when a route sends the batch to it
   * (ADR 1402); `undefined` when the step runs.
   */
  skip(batch: Batch, stepId: string): string | undefined;
  /** What follows `stepId` in `batch` once it succeeded or was skipped. */
  after(batch: Batch, stepId: string): Continuation;
  /** Whether `stepId` gets another attempt after a failed or cancelled one (`maxAttempts`). */
  mayRetry(batch: Batch, stepId: string): boolean;
  /** How many attempts `stepId` has had in the round its latest attempt ends in (ADR 0325). */
  roundAttempts(batch: Batch, stepId: string): number;
  /**
   * The step an `onFail` route (a failed check), an `onBlocked: findings` route, an
   * `onPullRequestFail` route (ADR 0219) or an `onConflict` route (ADR 1402) sends `batch` back to,
   * or `undefined` when `stepId` has no such route or its rounds are used up.
   */
  loopBack(batch: Batch, stepId: string, why: RouteWhy): string | undefined;
  /** The step the `why` route of `stepId` goes back to, whatever its rounds; `undefined` without one. */
  routesTo(stepId: string, why: RouteWhy): string | undefined;
  /**
   * How many rounds the `why` route of `stepId` has sent `batch` back, or `undefined` when the step
   * has no such route (ADR 0064, ADR 0192).
   */
  rounds(batch: Batch, stepId: string, why: RouteWhy): number | undefined;
  /** How many rounds the `why` route of `stepId` may take, or `undefined` without one (ADR 0226). */
  maxRounds(stepId: string, why: RouteWhy): number | undefined;
}

export interface Recipes {
  /** The recipe called `name`, or `undefined` when the Brewery has none. */
  find(name: string): Recipe | undefined;
}

/**
 * Whether `batch` skipped `stepId` by its `when`, so a route back to it has nothing to run. A step
 * that runs only when sent is passed over in the normal order and is no such step: a route goes to
 * it all the same (ADR 1402).
 */
export const skippedByWhen = (recipe: Recipe, batch: Batch, stepId: string): boolean =>
  batch.skipped?.has(stepId) === true && recipe.skip(batch, stepId) !== ONLY_WHEN_SENT;
