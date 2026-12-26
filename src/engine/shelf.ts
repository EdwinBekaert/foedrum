// One object for the Brewery's recipes, brewers and lenses, asked with the repository and commit of
// the batch that asks (docs/design/recipes/recipes.md).

import type { TurnedOff } from '../schemas/brewery-config.ts';
import type { State } from './fold.ts';
import type { LoadedRecipes, StepBrewers } from './recipe-files.ts';
import type { Asked, Recipes } from './recipes.ts';

export type ShelfKind = 'recipe' | 'brewer' | 'lens';

export interface Shelf {
  readonly recipes: Recipes;
  readonly brewers: StepBrewers & Required<Pick<StepBrewers, 'lens'>>;
  /** The names of `kind` that a new choice may take: none that is turned off. */
  offers(kind: ShelfKind, asked?: Asked): readonly string[];
}

/** The shelf over the loaded files of a Brewery, with what its foedrum.jsonc turns off. */
export function shelfOf(
  _loaded: Extract<LoadedRecipes, { valid: true }>,
  _turnedOff?: TurnedOff,
): Shelf {
  throw new Error('not implemented');
}

/** What the batch `batchId` asks the shelf with, in a Brewery of `repositories`. */
export function askedOf(
  _state: State,
  _batchId: string,
  _repositories: readonly { readonly repo: string }[],
): Asked {
  throw new Error('not implemented');
}
