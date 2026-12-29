// One object for the Brewery's recipes, brewers and lenses, asked with the repository and commit of
// the batch that asks (docs/design/recipes/recipes.md).

import type { TurnedOff } from '../schemas/brewery-config.ts';
import { PathSafeId } from '../schemas/ids.ts';
import type { Attempt, Replaced, State } from './fold.ts';
import type { LoadedRecipes, ShelvedBrewer, StepBrewers, StepChecks } from './recipe-files.ts';
import type { Asked, Recipes } from './recipes.ts';
import { ownRepoOf } from './repository-of.ts';
import { recordedStocktake } from './stocktake-record.ts';

export type ShelfKind = 'recipe' | 'brewer' | 'lens';

/** The Brewery's repositories, as far as a question needs them. */
export type Repositories = readonly { readonly repo: string }[];

export interface Shelf {
  readonly recipes: Recipes;
  readonly brewers: StepBrewers & Required<Pick<StepBrewers, 'lens'>>;
  /** The checks of the check steps of its recipes. */
  readonly checks: StepChecks;
  /**
   * The brewer called `name`, for one Foedrum runs outside every recipe, with the path of its file:
   * a repository's own begins with `.foedrum/`.
   */
  brewer(
    name: string,
    asked?: Asked,
  ): (Pick<ShelvedBrewer, 'brewer' | 'instructions'> & { path?: string }) | undefined;
  /** The names of `kind` that a new choice may take: none that is turned off. */
  offers(kind: ShelfKind, asked?: Asked): readonly string[];
}

/** The shelf over the loaded files of a Brewery, with what its foedrum.jsonc turns off. */
export function shelfOf(
  loaded: Extract<LoadedRecipes, { valid: true }>,
  turnedOff: TurnedOff = {},
): Shelf {
  const { recipes, brewers, checks, catalog, recipeNames } = loaded;
  const names = {
    recipe: recipeNames,
    brewer: catalog.brewers.map(({ name }) => name),
    lens: catalog.lenses.map(({ name }) => name),
  };
  const off = { recipe: turnedOff.recipes, brewer: turnedOff.brewers, lens: turnedOff.lenses };
  return {
    recipes,
    brewers: { ...brewers, lens: (name, asked) => brewers.lens?.(name, asked) },
    checks,
    brewer: (name) => catalog.brewers.find((each) => each.name === name),
    offers: (kind) => names[kind].filter((name) => !off[kind]?.includes(name)),
  };
}

/** The repositories a foedrum.jsonc names. */
export const configuredRepositories = (config: {
  repositories?: Readonly<Record<string, unknown>>;
}): Repositories => Object.keys(config.repositories ?? {}).map((repo) => ({ repo }));

/**
 * What to ask with for the repository `repo`, or for an order without one: the only repository of
 * the Brewery, else nothing.
 */
export function askedFor(repositories: Repositories, repo?: string): Asked {
  const own = repo ?? (repositories.length === 1 ? repositories[0]?.repo : undefined);
  return own === undefined ? {} : { repo: own };
}

/** `asked` with the files of `replaced` left out of the repository's. */
export const withReplaced = (asked: Asked, replaced: Replaced | undefined): Asked =>
  replaced === undefined ? asked : { ...asked, replaced: replaced.files.map(({ path }) => path) };

/**
 * What the batch `batchId` asks the shelf with, in a Brewery of `repositories`; nothing for a
 * reader with no state to read it from. `base` and `projectFiles` are the batch's latest; a choice
 * of a recipe gives those it is about to record. A batch whose repository's own files do not count
 * asks with no commit: nothing of the repository is read for it.
 */
export function askedOf(
  state: State | undefined,
  batchId: string,
  repositories: Repositories = [],
  base: string | undefined = state?.batches.get(batchId)?.base,
  projectFiles: boolean | undefined = state?.batches.get(batchId)?.projectFiles,
): Asked {
  // An id that is no path segment has recorded nothing; whoever builds its path refuses it.
  if (state === undefined || !PathSafeId.safeParse(batchId).success) return {};
  const asked = askedFor(repositories, ownRepoOf(state, batchId));
  // A claimed pull request and a stocktake start at a commit of their own, any other batch at the
  // base its recipe's choice recorded.
  const batch = state.batches.get(batchId);
  const commit =
    batch?.claimedPullRequest?.head ?? recordedStocktake(state, batchId)?.commit ?? base;
  if (asked.repo === undefined || commit === undefined || projectFiles === false) return asked;
  return withReplaced(
    projectFiles === true ? { ...asked, commit, counted: true } : { ...asked, commit },
    batch?.replaced,
  );
}

/**
 * What the batch `batchId` asked with when its attempt `ran` was scheduled, by what that attempt
 * recorded alone: a later choice may have moved the base, counted the files or named another
 * recipe, which says nothing of what it ran with. A claimed pull request never records that they
 * count, so nothing is read at its head. A stocktake may record no word on them, and asks by the
 * repository's switch.
 */
export function askedWhen(
  state: State,
  batchId: string,
  repositories: Repositories = [],
  ran: Attempt | undefined,
): Asked {
  const stock = recordedStocktake(state, batchId, ran?.recipe);
  if (stock !== undefined && ran?.projectFiles === undefined) {
    return { repo: stock.repo, commit: stock.commit };
  }
  const asked = askedFor(repositories, ownRepoOf(state, batchId));
  const commit = stock?.commit ?? ran?.base;
  return ran?.projectFiles === true && commit !== undefined
    ? withReplaced({ ...asked, commit, counted: true }, ran.replaced)
    : asked;
}

/** What an order in `repo` asks with: as `latest`, its latest batch, does, or with none yet. */
export const askedOfOrder = (
  state: State,
  latest: { readonly id: string } | undefined,
  repo: string | undefined,
  repositories: Repositories,
): Asked =>
  latest === undefined ? askedFor(repositories, repo) : askedOf(state, latest.id, repositories);

/** `recipes` as `asked` asks them, for the readers below that ask by name alone. */
export const recipesAsked = (recipes: Recipes, asked: Asked): Recipes => ({
  find: (name) => recipes.find(name, asked),
  turnedOff: (name) => recipes.turnedOff?.(name, asked),
  origin: (name) => recipes.origin?.(name, asked),
});

/** `recipes` as the batch `batchId` asks them. */
export const recipesFor = (
  recipes: Recipes,
  state: State,
  batchId: string,
  repositories: Repositories = [],
): Recipes => recipesAsked(recipes, askedOf(state, batchId, repositories));
