// When serve starts a later round of a guest tasting by itself (docs/design/intake/open-pull-requests.md).

import type { Recipe } from './recipes.ts';

/**
 * How long the newest push to a reviewed pull request must have been quiet before serve starts the
 * later round, in milliseconds: the recipe's `laterRoundAfter`, 15 minutes when it has none.
 */
export const quietPeriodMs = (_recipe: Recipe): number => {
  throw new Error('not implemented');
};
