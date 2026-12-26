// The recipes and the brewer Foedrum starts by itself, each named by a setting of foedrum.jsonc
// that has a default (docs/design/recipes/configuration.md).

import type { BreweryConfig } from '../schemas/brewery-config.ts';
import { MASH_IN } from './mash-in.ts';
import { NIP } from './nipper.ts';
import { PULL_REQUEST_RECIPE } from './pull-request-claims.ts';

export const EVALUATION_RECIPE = 'split-batch';
export const SANITIZER = 'sanitizer';

export type RoleSettings = Pick<
  BreweryConfig,
  'defaultRecipe' | 'pullRequestRecipe' | 'barkeeperRecipe' | 'evaluationRecipe' | 'sanitizerBrewer'
>;

/** The name each role has: what the setting names, else its default. */
export const rolesOf = (settings: RoleSettings = {}) => ({
  defaultRecipe: settings.defaultRecipe ?? MASH_IN,
  pullRequestRecipe: settings.pullRequestRecipe ?? PULL_REQUEST_RECIPE,
  barkeeperRecipe: settings.barkeeperRecipe ?? NIP,
  evaluationRecipe: settings.evaluationRecipe ?? EVALUATION_RECIPE,
  sanitizerBrewer: settings.sanitizerBrewer ?? SANITIZER,
});
export type Roles = ReturnType<typeof rolesOf>;
