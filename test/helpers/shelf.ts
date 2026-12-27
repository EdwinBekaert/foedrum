// The shelf's tests: a Brewery of two recipes whose files load from text, and recipes, brewers and
// checks that record what each lookup was asked with.

import assert from 'node:assert/strict';
import {
  type BreweryFiles,
  type LoadedRecipes,
  loadRecipes,
  type StepBrewers,
  type StepChecks,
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
  of: 'recipe' | 'turnedOff' | 'brewer' | 'has' | 'lens' | 'check';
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

/** `checks`, recording every lookup by a recipe's name. */
export const recordedChecks = (checks: StepChecks, lookups: Lookup[]): StepChecks => {
  const record = (name: string, asked: Asked | undefined): void => {
    lookups.push({ of: 'check', name, asked });
  };
  return {
    any: () => checks.any(),
    find: (recipe, stepId, asked) => {
      record(`${recipe} ${stepId}`, asked);
      return checks.find(recipe, stepId, asked);
    },
    proves: (recipe, stepId, asked) => {
      record(`${recipe} ${stepId}`, asked);
      return checks.proves(recipe, stepId, asked);
    },
    redProof: (recipe, asked) => {
      record(recipe, asked);
      return checks.redProof(recipe, asked);
    },
    surveys: (recipe, stepId, asked) => {
      record(`${recipe} ${stepId}`, asked);
      return checks.surveys?.(recipe, stepId, asked);
    },
    surveyCheck: (recipe, asked) => {
      record(recipe, asked);
      return checks.surveyCheck?.(recipe, asked);
    },
    measures: (recipe, stepId, asked) => {
      record(`${recipe} ${stepId}`, asked);
      return checks.measures?.(recipe, stepId, asked) === true;
    },
    runsSystem: (recipe, stepId, asked) => {
      record(`${recipe} ${stepId}`, asked);
      return checks.runsSystem?.(recipe, stepId, asked) === true;
    },
  };
};

/**
 * Fails unless `lookups` are some asked with `repo` alone, made before the batch's recipe was
 * chosen, and then some asked with the `commit` that choice recorded too, with no lookup of the
 * repository alone among them.
 */
export const assertCommitAskedOnceChosen = (
  lookups: readonly Lookup[],
  repo: string,
  commit: string,
): void => {
  const first = lookups.findIndex(({ asked }) => asked?.commit !== undefined);
  assert.ok(first > 0, `the first lookup with a commit is at ${first}`);
  assertAllAsked(lookups.slice(0, first), { repo });
  assertAllAsked(lookups.slice(first), { repo, commit });
};

/** Fails unless every lookup of `lookups`, of which there is at least one, was asked with `asked`. */
export const assertAllAsked = (lookups: readonly Lookup[], asked: Asked): void => {
  assert.ok(lookups.length > 0, 'nothing was looked up');
  for (const lookup of lookups) {
    // A lookup asked with no repository may leave the argument out.
    assert.deepStrictEqual(lookup.asked ?? {}, asked, `${lookup.of} ${lookup.name}`);
  }
};
