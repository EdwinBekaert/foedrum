// Which brewers `foedrum fix` may name: those of the setting `fixBrewers` that write and commit.

import { commits } from '../brewers/attempt-session.ts';
import type { ShelvedBrewer } from './recipe-files.ts';

const DEFAULT_FIX_BREWERS: readonly string[] = ['scrivener-docs', 'nipper', 'gauger', 'finer-fine'];

/**
 * Why a fix cannot name the brewer `name`, or undefined when it can. With no `catalog` of the
 * brewer files, the setting alone says it, and the session reads the file.
 */
export const fixBrewerRefusal = (
  name: string,
  setting: readonly string[] | undefined,
  catalog: readonly (ShelvedBrewer & { name: string })[] | undefined,
): string | undefined => {
  const committing = (each: string): boolean => {
    if (catalog === undefined) return true;
    const found = catalog.find((brewer) => brewer.name === each);
    return found !== undefined && commits(found.brewer);
  };
  const allowed = (setting ?? DEFAULT_FIX_BREWERS).filter(committing);
  return allowed.includes(name)
    ? undefined
    : `a fix cannot name the brewer ${name}: it names a brewer of fixBrewers that writes and commits, of ${allowed.join(', ')}`;
};
