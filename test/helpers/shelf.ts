// The shelf's tests: a Brewery of two recipes whose files load from text, and recipes and brewers
// that record what each lookup was asked with.

import assert from 'node:assert/strict';
import {
  type BreweryFiles,
  type LoadedRecipes,
  loadRecipes,
  type StepBrewers,
} from '../../src/engine/recipe-files.ts';
import type { Asked, Recipes } from '../../src/engine/recipes.ts';
import type { TurnedOff } from '../../src/schemas/brewery-config.ts';
import { brewerText, recipeText, writerFile } from './brewery-files.ts';
import { brewerStep } from './recipe-steps.ts';

export const lensFile = (name: string, text: string, root = '') => ({
  path: `${root}lenses/${name}.md`,
  text,
});

export const tasterFile = {
  path: 'brewers/taster.md',
  text: brewerText('taster', { output: { doc: 'taste.md', schema: 'tasting' } }),
};

/** A recipe that brews with `brewer`, then tastes through `lens`, then opens its pull request. */
export const tastedRecipe = (name: string, brewer: string, lens: string) => ({
  path: `recipes/${name}.jsonc`,
  text: recipeText(
    name,
    [
      brewerStep('brew', brewer),
      brewerStep('taste', 'taster', { lens, onFindings: { goto: 'brew', maxRounds: 1 } }),
      { action: 'openPullRequest' },
    ],
    { testFirst: false },
  ),
});

/** `pale`, and `stout` with a brewer and a lens of its own. */
export const twoRecipes: BreweryFiles = {
  recipes: [
    tastedRecipe('pale', 'brewmaster', 'diff/malt'),
    tastedRecipe('stout', 'packager', 'diff/hops'),
  ],
  brewers: [writerFile('brewmaster'), writerFile('packager'), tasterFile],
  lenses: [lensFile('diff/malt', 'Mind the malt.\n'), lensFile('diff/hops', 'Mind the hops.\n')],
};

/** `stout` turned off, with the brewer and the lens only it names. */
export const stoutOff: TurnedOff = {
  recipes: ['stout'],
  brewers: ['packager'],
  lenses: ['diff/hops'],
};

/** The loaded `files`, which must load with nothing wrong in what they turn off. */
export const loadedFrom = (
  files: BreweryFiles,
  turnedOff?: TurnedOff,
): Extract<LoadedRecipes, { valid: true }> => {
  const loaded = loadRecipes(files, turnedOff);
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  assert.deepStrictEqual(loaded.turnedOffProblems, []);
  return loaded;
};

/** One lookup by name, with what it was asked with. */
export interface Lookup {
  of: 'recipe' | 'turnedOff' | 'brewer' | 'has' | 'lens';
  name: string;
  asked: Asked | undefined;
}

export const recordedRecipes = (recipes: Recipes, lookups: Lookup[]): Recipes => ({
  find: (name, asked) => {
    lookups.push({ of: 'recipe', name, asked });
    return recipes.find(name, asked);
  },
  turnedOff: (name, asked) => {
    lookups.push({ of: 'turnedOff', name, asked });
    return recipes.turnedOff?.(name, asked);
  },
});

export const recordedBrewers = (brewers: StepBrewers, lookups: Lookup[]): StepBrewers => ({
  find: (recipe, stepId, asked) => {
    lookups.push({ of: 'brewer', name: `${recipe} ${stepId}`, asked });
    return brewers.find(recipe, stepId, asked);
  },
  has: (recipe, stepId, asked) => {
    lookups.push({ of: 'has', name: `${recipe} ${stepId}`, asked });
    return brewers.has(recipe, stepId, asked);
  },
  lens: (name, asked) => {
    lookups.push({ of: 'lens', name, asked });
    return brewers.lens?.(name, asked);
  },
});

/** Fails unless every lookup of `lookups`, of which there is at least one, was asked with `asked`. */
export const assertAllAsked = (lookups: readonly Lookup[], asked: Asked): void => {
  assert.ok(lookups.length > 0, 'nothing was looked up');
  for (const lookup of lookups) {
    // A lookup asked with no repository may leave the argument out.
    assert.deepStrictEqual(lookup.asked ?? {}, asked, `${lookup.of} ${lookup.name}`);
  }
};
