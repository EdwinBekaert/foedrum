// A repository's own recipes, brewers and lenses over the Brewery's and Foedrum's defaults
// (docs/design/recipes/recipes.md). Nothing calls it yet.

import type { TurnedOff } from '../schemas/brewery-config.ts';
import type { BreweryFile, BreweryFiles, LoadedRecipes } from './recipe-files.ts';
import type { Asked } from './recipes.ts';

/** A repository's own files, each by its path in the repository, under `.foedrum/`. */
export interface ProjectFiles {
  recipes: readonly BreweryFile[];
  brewers: readonly BreweryFile[];
  lenses: readonly BreweryFile[];
}

export interface ProjectSettings {
  /** What the Brewery's foedrum.jsonc turns off. */
  turnedOff?: TurnedOff;
  /** Whether check steps run with no OS sandbox here. */
  unsandboxed: boolean;
}

/** The load that answers what is asked, from each repository's files by `owner/name`. */
export function loadProjects(
  _brewery: BreweryFiles,
  _projects: ReadonlyMap<string, ProjectFiles>,
  _settings: ProjectSettings,
): (asked: Asked) => LoadedRecipes {
  throw new Error('not implemented');
}
