// How the state machine asks a recipe where a batch goes next (docs/design/recipes/recipes.md).
// The state machine handles every outcome and blocker kind itself; a recipe only answers these
// questions, so recipe files can change without touching the lifecycle.

import type { Origin, ScheduleRoute } from '../schemas/events.ts';
import type { ChosenBy, RecipeType } from '../schemas/recipe.ts';
import type { AttemptRef } from './attempt-key.ts';
import type { Batch, State } from './fold.ts';
import type { BrokenProject } from './project-files.ts';
import type { StepRead } from './step-files.ts';
import type { StockStep } from './stocktake-record.ts';

/** Why a route sends a batch back; `conflict` is the `onConflict` route's. */
export type RouteWhy = ScheduleRoute['why'] | 'conflict';

/** What `skip` answers for a step that only a route sends the batch to. */
export const ONLY_WHEN_SENT = 'it runs only when a route sends the batch to it';

/** A person's choice that schedules a step of its own. */
export type ChosenOption = ChosenBy;

/**
 * An action step the engine runs itself, never a brewer: rack's three, `writeLearnings`,
 * `writeReport`, `writeFindings`, and a `gate: "human"` step, whose attempt ends at once and waits
 * for approve.
 */
export type RecipeAction =
  | 'openPullRequest'
  | 'writeLearnings'
  | 'writeReport'
  | 'writeFindings'
  | 'gate'
  | 'archive'
  | 'deleteArchives'
  | 'deleteTemporary';

/** The id of a stocktake recipe's parallel group of Stocktakers. */
export const STOCKTAKING_GROUP = 'stocktaking';

/** What a human gate's attempt ends with: no plan, a go to wait for. */
export const GATE_OUTPUT = { gate: 'human' } as const;

/** What follows a step that succeeded or was skipped. */
export type Continuation =
  | { kind: 'step'; stepId: string }
  /**
   * The recipe is done: the batch goes on tap with these pull requests, and with the one its step
   * `opens` opened, when the recipe has an openPullRequest step that the batch did not skip by its
   * `when`.
   */
  | { kind: 'done'; pullRequests: readonly string[]; opens?: string };

/**
 * When a running attempt counts as stalled: a hung process, with no line from its stream for
 * `minutes` minutes.
 */
export interface Stall {
  minutes: number;
}

/** Whether `recipe` cleans up the Brewery: one of its steps archives finished batches. */
export const cleansUp = (recipe: Recipe): boolean =>
  recipe.steps.some((stepId) => recipe.action(stepId) === 'archive');

/** Whether `recipe` learns: one of its steps lists proposals for a person to choose. */
export const learns = (recipe: Recipe): boolean =>
  recipe.steps.some((stepId) => recipe.choosesProposals(stepId));

/** The recipes that need a schedules entry, by name: those that clean up and those that learn. */
export interface RecipeDuties {
  cleanup: readonly string[];
  learning: readonly string[];
}

export interface Recipe {
  /** What kind of work it does: `mash` chooses a recipe or makes a plan, `brew` builds. */
  readonly type: RecipeType;
  /** Set on a recipe with `"guest": true`, which reviews a pull request someone else wrote. */
  readonly guest?: true;
  /** How many of its batches may brew at once; absent when it has no limit of its own. */
  readonly concurrency?: number;
  /** Its `laterRoundAfter` in milliseconds; absent when the recipe sets none (`quietPeriodMs`). */
  readonly laterRoundAfterMs?: number;
  /**
   * Only on a stocktake recipe, one whose `stocktaking` group is of Stocktakers and that has a
   * writeReport step: its name, and those Stocktaker steps with the lens each reads through, in its
   * order.
   */
  readonly stocktakes?: { readonly name: string; readonly steps: readonly StockStep[] };
  /**
   * The step whose brewer has the docsOnly guard, the recipe's docs step, where a findings round
   * that names only docs goes; absent when the recipe has none.
   */
  readonly docs?: string;
  /** The step a batch starts with. */
  readonly firstStep: string;
  /**
   * Its step ids in the order the recipe lists them, a parallel group's children in its place: what
   * the status comment shows.
   */
  readonly steps: readonly string[];
  /** Whether the recipe has a step `stepId`: a parallel group, or a child of one, too. */
  has(stepId: string): boolean;
  /**
   * The children of `stepId`, in the recipe's order, when it is a parallel group, whose attempts
   * run side by side; `undefined` for any other step.
   */
  children(stepId: string): readonly string[] | undefined;
  /**
   * The Brett step and the Taster's step that the parallel group `groupId` runs side by side, each
   * with its own route back; `undefined` for any other group or step.
   */
  reviews(groupId: string): { brett: string; taster: string } | undefined;
  /** The parallel group `stepId` is a child of, or `undefined` when it is none's. */
  group(stepId: string): string | undefined;
  /**
   * The lenses the Taster at `stepId` reviews through, in the step's order; none for any other
   * step.
   */
  lenses(stepId: string): readonly string[];
  /**
   * Whether the child `stepId` of a parallel group runs again after every round back along the
   * group's findings route, whatever it found (`everyRound`).
   */
  everyRound(stepId: string): boolean;
  /**
   * Whether `stepId` is an interactive brewer step: its attempts run as a person's session, which
   * only a driver with a terminal opens.
   */
  interactive(stepId: string): boolean;
  /** Whether the answer to the question of `stepId` chooses the batch's recipe (`chooses: "recipe"`). */
  choosesRecipe(stepId: string): boolean;
  /**
   * Whether the answer to the question of `stepId` accepts proposals by their numbers
   * (`chooses: "proposals"`).
   */
  choosesProposals(stepId: string): boolean;
  /**
   * Whether the answer to the question of `stepId` is the verdict of a check of a bug report, close
   * or brew (`chooses: "verdict"`).
   */
  choosesVerdict(stepId: string): boolean;
  /**
   * The prove step that proves the rules of the list `stepId` asks (`prove: "<stepId>"`), or
   * `undefined` when no prove step names it.
   */
  proveStep(stepId: string): string | undefined;
  /**
   * The step a person's `option` schedules (`chosenBy`), or `undefined` when the recipe has none;
   * no step continues to it.
   */
  chosen(option: ChosenOption): string | undefined;
  /** The action `stepId` is, which the engine runs itself; `undefined` for any other step. */
  action(stepId: string): RecipeAction | undefined;
  /** Whether `stepId` is a check step, whose checks the engine runs. */
  check(stepId: string): boolean;
  /** How old, in milliseconds, what the delete action `stepId` removes is. */
  olderThan(stepId: string): number | undefined;
  /**
   * Whether an attempt at `stepId` merges the base into its worktree before it runs: the recipe's
   * last check step that expects to pass, when an openPullRequest step follows it.
   */
  mergesBase(stepId: string): boolean;
  /**
   * Whether `stepId` is the step the recipe's first red proof proves: an attempt at it after its
   * success starts where that success ended, before the later steps' commits.
   */
  proven(stepId: string): boolean;
  /** The red proof that proves the tests of `stepId`, or `undefined` when no red proof does. */
  proofOf(stepId: string): string | undefined;
  /**
   * The red proof a Taster on its own comes right after, and the step it proves: that Taster reads
   * the new tests alone. `undefined` for any other step.
   */
  proofBefore(stepId: string): { red: string; proven: string } | undefined;
  /** How long an attempt at `stepId` may take, in milliseconds. */
  deadlineMs(stepId: string): number;
  /** When an attempt at `stepId` stalls, or `undefined` when it has no stall limit. */
  stall(stepId: string): Stall | undefined;
  /**
   * Why the batch passes `stepId` over when it reaches it: a `when` false for `batch`, or
   * `ONLY_WHEN_SENT`; `undefined` when the step runs.
   */
  skip(batch: Batch, stepId: string): string | undefined;
  /** What follows `stepId` in `batch` once it succeeded or was skipped. */
  after(batch: Batch, stepId: string): Continuation;
  /** Whether `stepId` gets another attempt after a failed or cancelled one (`maxAttempts`). */
  mayRetry(batch: Batch, stepId: string): boolean;
  /** How many attempts `stepId` has had in the round its latest attempt ends in. */
  roundAttempts(batch: Batch, stepId: string): number;
  /**
   * The step the `why` route of `stepId` sends `batch` back to, or `undefined` when it has no such
   * route or its rounds are used up.
   */
  loopBack(batch: Batch, stepId: string, why: RouteWhy): string | undefined;
  /** The step the `why` route of `stepId` goes back to, whatever its rounds; `undefined` without one. */
  routesTo(stepId: string, why: RouteWhy): string | undefined;
  /**
   * How many rounds the `why` route of `stepId` has sent `batch` back, or `undefined` when the step
   * has no such route.
   */
  rounds(batch: Batch, stepId: string, why: RouteWhy): number | undefined;
  /** How many rounds the `why` route of `stepId` may take, or `undefined` without one. */
  maxRounds(stepId: string, why: RouteWhy): number | undefined;
}

/**
 * What a recipe, brewer or lens is asked with: the repository of the batch that asks and the commit
 * its change starts at. Without a single repository neither is given; without a recorded start,
 * no commit.
 */
export interface Asked {
  readonly repo?: string;
  readonly commit?: string;
  /**
   * The batch that asks recorded that its repository's own files count for it, so it keeps them
   * whatever the repository's switch says now.
   */
  readonly counted?: true;
  /** The repository's files that the engineer's answer replaced by another version of each. */
  readonly replaced?: readonly string[];
}

/** A recipe name that takes one version of a recipe file, `<origin>/<name>`, as a label gives it. */
const EXACT = /^(project|brewery|default)\/(.+)$/;

/** The name of the recipe file `recipe` names, and the version of it, when it names one. */
export const recipeVersion = (recipe: string): { name: string; origin?: Origin } => {
  const [, origin, name] = EXACT.exec(recipe) ?? [];
  return name === undefined ? { name: recipe } : { name, origin: origin as Origin };
};

export interface Recipes {
  /** The recipe called `name`, or `undefined` when the Brewery has none. */
  find(name: string, asked?: Asked): Recipe | undefined;
  /**
   * Why no batch is started on the recipe `name`, when the Brewery turned it off or the files of
   * the repository it is asked with are broken; `find` still gives it, for the batches already on
   * it.
   */
  turnedOff?(name: string, asked?: Asked): string | undefined;
  /**
   * Whether the own files of `repo` count for a new choice of a recipe there. Absent where the
   * recipes are read from no repository.
   */
  projectFiles?(repo: string): boolean;
  /** Why the latest read of the own files of `repo` at `commit` failed, when it did. */
  unreadOwn?(repo: string, commit: string): string | undefined;
  /**
   * What keeps the files `asked` names from loading for a new order; undefined when they load, or
   * were not read.
   */
  broken?(asked: Asked): BrokenProject | undefined;
  /** Whose file the recipe `name` is, as asked. */
  origin?(name: string, asked?: Asked): Origin | undefined;
  /** The files step `stepId` of the recipe `name` reads; undefined for a step of no brewer. */
  stepFiles?(name: string, stepId: string, asked?: Asked): StepRead | undefined;
}

/** Whether the Taster at `stepId` reviews a plan, not a diff: its lenses are plan lenses. */
export const reviewsPlan = (recipe: Pick<Recipe, 'lenses'>, stepId: string): boolean =>
  recipe.lenses(stepId)[0]?.startsWith('plan/') === true;

/** The recipe the attempt `ref` was scheduled under, which defines its step. */
export const recipeOf = (
  state: State,
  recipes: Recipes,
  ref: AttemptRef,
  asked?: Asked,
): Recipe | undefined => {
  const batch = state.batches.get(ref.batchId);
  const name =
    batch?.steps.get(ref.stepId)?.attempts.get(ref.attempt)?.recipe ?? batch?.recipe?.name;
  return name === undefined ? undefined : recipes.find(name, asked);
};

/** Whether `batch` skipped `stepId` by its `when`, so a route back to it has nothing to run. */
export const skippedByWhen = (recipe: Recipe, batch: Batch, stepId: string): boolean =>
  batch.skipped?.has(stepId) === true && recipe.skip(batch, stepId) !== ONLY_WHEN_SENT;

/**
 * Where a findings round of `stepId` can go when `batch` skipped its route's step with test-first
 * off: the first step after that one, before `stepId`, that the batch ran; undefined otherwise.
 */
export const ranPastTestFirst = (
  recipe: Recipe,
  batch: Batch,
  stepId: string,
): string | undefined => {
  const goto = recipe.routesTo(stepId, 'findings');
  if (goto === undefined || batch.skipped?.has(goto) !== true) return undefined;
  if (recipe.skip(batch, goto) !== 'recipe.testFirst') return undefined;
  for (let at = recipe.after(batch, goto); at.kind === 'step' && at.stepId !== stepId; ) {
    if (batch.steps.has(at.stepId)) return at.stepId;
    at = recipe.after(batch, at.stepId);
  }
  return undefined;
};
