// Where an attempt the tests guard refused goes (ADR 0528, amending ADR 0358): to the step whose
// tests it kept, once in each pass, instead of trying again until the batch is Stuck.

import type { Batch } from './fold.ts';
import { routeRounds } from './recipe-files.ts';
import type { Recipe, Recipes } from './recipes.ts';

/** How the reason of an attempt the testsUnchanged guard refused starts. */
export const TESTS_GUARD_REFUSAL = 'the guard testsUnchanged: ';

/** The step the recipe's first red proof proves, the Gauger's; undefined when it has none. */
export const provenStepOf = (recipe: Recipe): string | undefined =>
  recipe.steps.find((stepId) => recipe.proven(stepId));

/**
 * The step the findings of `stepId` that name the Gauger's tests go back to: the proven step, when
 * `stepId` is a lone step whose findings route goes to another step, so no group settles it and the
 * route does not already go there (ADR 0528).
 */
export function gaugerOf(recipe: Recipe, stepId: string): string | undefined {
  const goto = recipe.routesTo(stepId, 'findings');
  const proven = provenStepOf(recipe);
  return goto === undefined || goto === proven || recipe.group(stepId) !== undefined
    ? undefined
    : proven;
}

/**
 * `gaugerOf` in the recipe `name` of `recipes`, the one an attempt was scheduled under; none when
 * the attempt names no recipe or the Brewery has none of that name any more.
 */
export function gaugerInRecipe(
  recipes: Recipes,
  name: string | undefined,
  stepId: string,
): string | undefined {
  const recipe = name === undefined ? undefined : recipes.find(name);
  return recipe === undefined ? undefined : gaugerOf(recipe, stepId);
}

/**
 * The step an attempt of `stepId` that failed with `reason` goes to along a failed route: the
 * proven step, when the tests guard refused the attempt and the pass has not handed it over yet. A
 * second refusal in the same pass is none, so the step's attempts run out as before (ADR 0528).
 */
export function handOverOf(
  recipe: Recipe,
  batch: Batch,
  stepId: string,
  reason: string,
): string | undefined {
  const proven = provenStepOf(recipe);
  if (proven === undefined || !reason.startsWith(TESTS_GUARD_REFUSAL)) return undefined;
  const route = { why: 'failed', goto: proven, perPass: true } as const;
  return routeRounds(batch, recipe.steps, stepId, route, [stepId]) === 0 ? proven : undefined;
}
