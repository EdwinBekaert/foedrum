// A fake of the Brewery's recipes for state machine tests: steps in a line, with optional loops back.

import type { Attempt, Batch } from '../../src/engine/fold.ts';
import {
  actionMayRetry,
  checkMayRetry,
  deliveryRound,
  readingRound,
  routeRounds,
} from '../../src/engine/recipe-files.ts';
import type {
  ChosenOption,
  Recipe,
  RecipeAction,
  Recipes,
  RouteWhy,
  Stall,
} from '../../src/engine/recipes.ts';
import type { RecipeType } from '../../src/schemas/recipe.ts';

export interface FakeRecipe {
  steps: readonly string[];
  /** What kind of work it does (ADR 0365); default brew. */
  type?: RecipeType;
  /** The stall limit of every step; default none. */
  stall?: Stall;
  /**
   * Attempts per round of every brewer step, since its latest that delivered (ADR 0325), before
   * the batch is Stuck; default 2. Actions and check steps have the loaded recipe's own limits.
   */
  maxAttempts?: number;
  /** The `when` that is false for each step the batch skips, by step id; default none. */
  skips?: Readonly<Record<string, string>>;
  /**
   * Where a failed check, a step blocked by findings or an open pull request that failed (ADR 0219)
   * goes back to, by step id.
   */
  routes?: Readonly<Record<string, Partial<Record<RouteWhy, string>>>>;
  /** The rounds of every route; default no limit. */
  maxRounds?: number;
  /**
   * The steps whose findings route counts its rounds per pass, as a non-Taster brewer's onBlocked
   * route does (ADR 0461); default none. A failed check's route always counts per pass, and an
   * open pull request's over the batch's life, as in the loaded recipe.
   */
  perPass?: readonly string[];
  /** The check steps, whose checks the engine runs (ADR 0069); default none. */
  checks?: readonly string[];
  /** The steps that are actions the engine runs itself, by step id; default none (ADR 0071). */
  actions?: Readonly<Record<string, RecipeAction>>;
  /** How old what each delete action removes is, in milliseconds, by step id (ADR 0383). */
  olderThan?: Readonly<Record<string, number>>;
  pullRequests?: readonly string[];
  /** The steps whose attempts merge the base before they run (ADR 0164); default none. */
  merges?: readonly string[];
  /** The step a red proof proves, which starts again at its own success (ADR 0358); default none. */
  proven?: string;
  /** The children of each step that is a parallel group, by its id (ADR 0168); default none. */
  groups?: Readonly<Record<string, readonly string[]>>;
  /** The children that run again after every round back for findings (ADR 0357); default none. */
  everyRound?: readonly string[];
  /** The interactive steps, whose attempts run as a person's session (ADR 0222); default none. */
  interactive?: readonly string[];
  /** The steps whose answer chooses the batch's recipe (ADR 0232); default none. */
  chooses?: readonly string[];
  /** The step each option of a person's choice schedules (ADR 0286), which no step continues to. */
  chosen?: Readonly<Partial<Record<ChosenOption, string>>>;
}

export const hour = 3_600_000;

export const fakeRecipe = ({
  steps,
  type = 'brew',
  stall,
  maxAttempts = 2,
  skips = {},
  routes = {},
  checks = [],
  actions = {},
  olderThan = {},
  pullRequests = ['https://github.com/acme/api/pull/7'],
  merges = [],
  proven,
  groups = {},
  everyRound = [],
  interactive = [],
  chooses = [],
  chosen = {},
  maxRounds = Number.POSITIVE_INFINITY,
  perPass = [],
}: FakeRecipe): Recipe => {
  const [firstStep] = steps;
  if (firstStep === undefined) throw new Error('A recipe needs a step');
  // The step that opens the pull request, which the batch goes on tap with (ADR 0071).
  const opens = steps.find((stepId) => actions[stepId] === 'openPullRequest');
  const attemptsOf = (batch: Batch, stepId: string): readonly Attempt[] => [
    ...(batch.steps.get(stepId)?.attempts.values() ?? []),
  ];
  // As the loaded recipe does, a check step's round runs since its latest attempt that read the
  // tree, and any other step's since its latest that delivered (ADR 0325).
  const roundOf = (batch: Batch, stepId: string) =>
    (checks.includes(stepId) ? readingRound : deliveryRound)(attemptsOf(batch, stepId));
  // Each kind of step gets the loaded recipe's attempts for it; a brewer step gets maxAttempts.
  const mayRetry: Recipe['mayRetry'] = (batch, stepId) => {
    if (checks.includes(stepId)) return checkMayRetry(attemptsOf(batch, stepId));
    if (actions[stepId] !== undefined) return actionMayRetry(attemptsOf(batch, stepId));
    return roundOf(batch, stepId).length < maxAttempts;
  };
  const groupOf = (stepId: string): string | undefined =>
    Object.entries(groups).find(([, children]) => children.includes(stepId))?.[0];
  // The line of steps the batch's path runs through, a group's children in its place.
  const line = steps.flatMap((stepId) => groups[stepId] ?? [stepId]);
  // As the loaded recipe does, through the same count (`routeRounds`): the children of a group
  // share its findings route's rounds (ADR 0354), a failed check's route and a findings route of
  // `perPass` count per pass (ADR 0461), and an open pull request's route over the batch's life
  // (ADR 0369).
  const roundsOf: Recipe['rounds'] = (batch, stepId, why) => {
    const goto = routes[stepId]?.[why];
    if (goto === undefined) return undefined;
    const group = groupOf(stepId);
    const from = why === 'findings' && group !== undefined ? (groups[group] ?? []) : [stepId];
    const counted = why === 'failed' || (why === 'findings' && perPass.includes(stepId));
    return routeRounds(batch, line, stepId, { why, goto, perPass: counted }, from);
  };
  return {
    type,
    firstStep,
    steps: line,
    has: (stepId) => steps.includes(stepId) || groupOf(stepId) !== undefined,
    children: (stepId) => groups[stepId],
    group: groupOf,
    everyRound: (stepId) => everyRound.includes(stepId),
    interactive: (stepId) => interactive.includes(stepId),
    choosesRecipe: (stepId) => chooses.includes(stepId),
    chosen: (option) => chosen[option],
    action: (stepId) => actions[stepId],
    check: (stepId) => checks.includes(stepId),
    olderThan: (stepId) => olderThan[stepId],
    mergesBase: (stepId) => merges.includes(stepId),
    proven: (stepId) => stepId === proven,
    // As the loaded recipe does, a parallel group has no deadline: only its children are scheduled.
    deadlineMs: (stepId) => {
      if (groups[stepId] !== undefined) throw new Error(`${stepId} is a parallel group`);
      return hour;
    },
    stall: () => stall,
    skip: (_batch, stepId) => skips[stepId],
    after: (_batch, stepId) => {
      const chosenSteps: readonly (string | undefined)[] = Object.values(chosen);
      const next = steps.slice(steps.indexOf(stepId) + 1).find((id) => !chosenSteps.includes(id));
      if (next !== undefined) return { kind: 'step', stepId: next };
      return opens === undefined
        ? { kind: 'done', pullRequests }
        : { kind: 'done', pullRequests, opens };
    },
    mayRetry,
    roundAttempts: (batch, stepId) => roundOf(batch, stepId).length,
    rounds: roundsOf,
    maxRounds: (stepId, why) => (routes[stepId]?.[why] === undefined ? undefined : maxRounds),
    loopBack: (batch, stepId, why) =>
      (roundsOf(batch, stepId, why) ?? 0) < maxRounds ? routes[stepId]?.[why] : undefined,
    routesTo: (stepId, why) => routes[stepId]?.[why],
  };
};

export const fakeRecipes = (recipes: Readonly<Record<string, Recipe>>): Recipes => ({
  find: (name) => recipes[name],
});
