// A loaded recipe with a Blender step (#1402, ADR 1402), for tests that read what a conflict route
// of its steps does: the fix step, the Blender that runs only when sent, green with its conflict
// route, and the openPullRequest action with its own.

import assert from 'node:assert/strict';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Recipes } from '../../src/engine/recipes.ts';
import { recipeText, writerFile } from './brewery-files.ts';

/** The steps of recipe `pint`: a conflict goes to `blend`, three rounds, at green and on the pull request. */
export const blenderSteps: readonly unknown[] = [
  { id: 'implement', brewer: 'cellarman' },
  { id: 'blend', brewer: 'blender', model: 'strong', onlyWhenSent: true },
  {
    id: 'green',
    check: 'test',
    onFail: { goto: 'implement', maxRounds: 2 },
    onConflict: { goto: 'blend', maxRounds: 3 },
  },
  {
    action: 'openPullRequest',
    onPullRequestFail: { goto: 'implement', maxRounds: 2 },
    onConflict: { goto: 'blend', maxRounds: 3 },
  },
];

/** The loaded recipes of `steps`, a recipe `pint` of the Cellarman and the Blender. */
export const blenderRecipes = (steps: readonly unknown[] = blenderSteps): Recipes => {
  const loaded = loadRecipes({
    recipes: [
      { path: 'recipes/pint.jsonc', text: recipeText('pint', steps, { testFirst: false }) },
    ],
    brewers: [writerFile('cellarman'), writerFile('blender')],
  });
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded.recipes;
};
