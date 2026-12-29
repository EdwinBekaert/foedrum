// Which brewers `foedrum fix` may name: those of the setting `fixBrewers` that write and commit.

import type { ShelvedBrewer } from './recipe-files.ts';

/** Why a fix cannot name the brewer `name`, or undefined when it can. */
export const fixBrewerRefusal = (
  _name: string,
  _setting: readonly string[] | undefined,
  _catalog: readonly (ShelvedBrewer & { name: string })[],
): string | undefined => {
  throw new Error('not implemented');
};
