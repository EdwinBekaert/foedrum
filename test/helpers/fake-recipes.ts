// A fake of the Brewery's recipes for state machine tests: steps in a line, with optional loops back.
// What each field means in a real recipe: docs/design/recipes/recipes.md.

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
  /** What kind of work it does; default brew. */
  type?: RecipeType;
  /** Whether it reviews a pull request someone else wrote; default no. */
  guest?: boolean;
  /** The stall limit of every step; default none. */
  stall?: Stall;
  /**
   * Attempts per round of every brewer step, since its latest that delivered, before the batch is
   * Stuck; default 2. Actions and check steps have the loaded recipe's own limits.
   */
  maxAttempts?: number;
  /** The `when` that is false for each step the batch skips, by step id; default none. */
  skips?: Readonly<Record<string, string>>;
  /**
   * Where a failed check, a step blocked by findings or an open pull request that failed goes back
   * to, by step id.
   */
  routes?: Readonly<Record<string, Partial<Record<RouteWhy, string>>>>;
  /** The rounds of every route; default no limit. */
  maxRounds?: number;
  /** The blocking Brett steps, whose findings route counts over the batch's life; default none. */
  blockingBrett?: readonly string[];
  /** The deadline of each of its steps, in milliseconds; default an hour. */
  deadlineMs?: number;
  /** The check steps, whose checks the engine runs; default none. */
  checks?: readonly string[];
  /** The steps that are actions the engine runs itself, by step id; default none. */
  actions?: Readonly<Record<string, RecipeAction>>;
  /** How old what each delete action removes is, in milliseconds, by step id. */
  olderThan?: Readonly<Record<string, number>>;
  pullRequests?: readonly string[];
  /** The steps whose attempts merge the base before they run; default none. */
  merges?: readonly string[];
  /** The step a red proof proves, which starts again at its own success; default none. */
  proven?: string;
  /** The children of each step that is a parallel group, by its id; default none. */
  groups?: Readonly<Record<string, readonly string[]>>;
  /** The children that run again after every round back for findings; default none. */
  everyRound?: readonly string[];
  /** The lenses each Taster's step reviews through, by step id; default none. */
  lenses?: Readonly<Record<string, readonly string[]>>;
  /** The interactive steps, whose attempts run as a person's session; default none. */
  interactive?: readonly string[];
  /** The steps whose answer chooses the batch's recipe; default none. */
  chooses?: readonly string[];
  /** The steps whose answer accepts proposals by their numbers; default none. */
  proposes?: readonly string[];
  /** The steps whose answer is the verdict of a check of a bug report, close or brew; default none. */
  verdicts?: readonly string[];
  /** The step whose list each prove step proves, by the prove step's id; default none. */
  proves?: Readonly<Record<string, string>>;
  /** The step each option of a person's choice schedules, which no step continues to. */
  chosen?: Readonly<Partial<Record<ChosenOption, string>>>;
}

export const hour = 3_600_000;

export const fakeRecipe = ({
  steps,
  type = 'brew',
  guest = false,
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
  lenses = {},
  interactive = [],
  chooses = [],
  proposes = [],
  verdicts = [],
  proves = {},
  chosen = {},
  maxRounds = Number.POSITIVE_INFINITY,
  blockingBrett = [],
  deadlineMs = hour,
}: FakeRecipe): Recipe => {
  const [firstStep] = steps;
  if (firstStep === undefined) throw new Error('A recipe needs a step');
  // The step that opens the pull request, which the batch goes on tap with.
  const opens = steps.find((stepId) => actions[stepId] === 'openPullRequest');
  const attemptsOf = (batch: Batch, stepId: string): readonly Attempt[] => [
    ...(batch.steps.get(stepId)?.attempts.values() ?? []),
  ];
  // As the loaded recipe does, a check step's round runs since its latest attempt that read the
  // tree, and any other step's since its latest that delivered.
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
  // Through the loaded recipe's count (`routeRounds`): the children of a group share its findings
  // route's rounds, a failed check's route counts per pass, and an open pull request's route over
  // the batch's life. A findings route counts per run, as a Taster's does, but a blocking Brett
  // step's, which counts over the batch's life. The fake has no other brewer whose onBlocked route
  // counts per pass.
  const roundsOf: Recipe['rounds'] = (batch, stepId, why) => {
    const goto = routes[stepId]?.[why];
    if (goto === undefined) return undefined;
    const group = groupOf(stepId);
    const siblings = group === undefined ? [stepId] : (groups[group] ?? []);
    const apart = why !== 'findings' || siblings.some((id) => blockingBrett.includes(id));
    const from = apart ? [stepId] : siblings;
    const life = why === 'findings' && blockingBrett.includes(stepId);
    const route = {
      why,
      goto,
      perPass: why === 'failed',
      ...(life ? { life: true as const } : {}),
    };
    return routeRounds(batch, line, stepId, route, from);
  };
  return {
    type,
    ...(guest ? { guest: true as const } : {}),
    firstStep,
    steps: line,
    has: (stepId) => steps.includes(stepId) || groupOf(stepId) !== undefined,
    children: (stepId) => groups[stepId],
    reviews: (groupId) => {
      const children = groups[groupId] ?? [];
      const brett = children.find((id) => blockingBrett.includes(id));
      const taster = children.find((id) => id !== brett);
      return brett === undefined || taster === undefined ? undefined : { brett, taster };
    },
    group: groupOf,
    lenses: (stepId) => lenses[stepId] ?? [],
    everyRound: (stepId) => everyRound.includes(stepId),
    interactive: (stepId) => interactive.includes(stepId),
    choosesRecipe: (stepId) => chooses.includes(stepId),
    choosesProposals: (stepId) => proposes.includes(stepId),
    choosesVerdict: (stepId) => verdicts.includes(stepId),
    proveStep: (stepId) => Object.entries(proves).find(([, of]) => of === stepId)?.[0],
    chosen: (option) => chosen[option],
    action: (stepId) => actions[stepId],
    check: (stepId) => checks.includes(stepId),
    olderThan: (stepId) => olderThan[stepId],
    mergesBase: (stepId) => merges.includes(stepId),
    proven: (stepId) => stepId === proven,
    proofOf: (stepId) =>
      stepId === proven
        ? steps.slice(steps.indexOf(stepId) + 1).find((id) => checks.includes(id))
        : undefined,
    // Its steps have no brewer, so none is a Taster that reads a red proof's tests.
    proofBefore: () => undefined,
    // As the loaded recipe does, a parallel group has no deadline: only its children are scheduled.
    deadlineMs: (stepId) => {
      if (groups[stepId] !== undefined) throw new Error(`${stepId} is a parallel group`);
      return deadlineMs;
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
