// The brewer whose step writes a pull request's How it works in a recipe (#1531).

import type { StepBrewers } from './recipe-files.ts';
import type { Recipes } from './recipes.ts';

/**
 * The brewer of recipe `recipe` that writes the pull request's How it works, as its line of a body
 * without it names it after "the" (`Cellarman`, `Finer`); `undefined` when the recipe has none or
 * no such recipe exists.
 */
export const writingBrewerOf = (
  _recipes: Recipes,
  _brewers: StepBrewers,
  _recipe: string,
): string | undefined => {
  throw new Error('not implemented');
};
