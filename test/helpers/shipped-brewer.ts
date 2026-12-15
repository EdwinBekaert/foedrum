// A shipped brewer for a test of the brewer's own file, found by its name and never through a
// recipe's step (ADR 0366): the test is about `defaults/brewers/<name>.md`, so it holds when a
// recipe's steps change.

import { join } from 'node:path';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { loadRecipes, type ShelvedBrewer } from '../../src/engine/recipe-files.ts';

let shipped: readonly (ShelvedBrewer & { name: string })[] | undefined;

const shippedBrewers = (): readonly (ShelvedBrewer & { name: string })[] => {
  if (shipped !== undefined) return shipped;
  const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
  if (!loaded.valid)
    throw new Error(`the shipped defaults do not load: ${loaded.problems.join('\n')}`);
  shipped = loaded.catalog.brewers;
  return shipped;
};

/** The shipped brewer `name`, such as `cellarman`: its frontmatter and its instructions. */
export const shippedBrewer = (name: string): ShelvedBrewer => {
  const found = shippedBrewers().find((brewer) => brewer.name === name);
  if (found === undefined) throw new Error(`the defaults ship no brewer ${name}`);
  return found;
};
