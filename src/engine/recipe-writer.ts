// The brewer whose step writes a pull request's How it works in a recipe.

import { NIP, POLISHING, PULL_REQUEST } from '../schemas/out-doc.ts';
import type { StepBrewers } from './recipe-files.ts';
import type { Asked, Recipes } from './recipes.ts';

// In the order they write it: the Cellarman's out doc holds the sections, and in a recipe with
// none the Finer's polish or the Nipper does the order's work.
const WRITING_SCHEMAS = [PULL_REQUEST, POLISHING, NIP];

/**
 * The brewer of recipe `recipe` that writes the pull request's How it works, as its line of a body
 * without it names it after "the" (`Cellarman`, `Finer`); `undefined` when the recipe has none or
 * no such recipe exists.
 */
export const writingBrewerOf = (
  recipes: Recipes,
  brewers: StepBrewers,
  recipe: string,
  asked?: Asked,
): string | undefined => {
  const steps = recipes.find(recipe, asked)?.steps ?? [];
  for (const schema of WRITING_SCHEMAS) {
    for (const stepId of steps) {
      const found = brewers.find(recipe, stepId, asked);
      if (found?.brewer.output.schema === schema) {
        const [role = ''] = found.brewer.name.split('-');
        return `${role.charAt(0).toUpperCase()}${role.slice(1)}`;
      }
    }
  }
  return undefined;
};
