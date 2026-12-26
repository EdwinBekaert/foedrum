// When serve starts a later round of a guest tasting by itself (docs/design/intake/open-pull-requests.md).

import { batchesOf } from './bump-orders.ts';
import type { State } from './fold.ts';
import { briefPosted } from './guest-rounds.ts';
import { checkPassed, type ReadCheck } from './pr-checks.ts';
import type { Recipe } from './recipes.ts';

const DEFAULT_QUIET_MS = 15 * 60_000;

/**
 * How long the newest push to a reviewed pull request must have been quiet before serve starts the
 * later round, in milliseconds: the `laterRoundAfter` of the recipe pullRequestRecipe names, 15
 * minutes when it has none or the Brewery has no such recipe.
 */
export const quietPeriodMs = (recipe: Recipe | undefined): number =>
  recipe?.laterRoundAfterMs ?? DEFAULT_QUIET_MS;

/** Whether a guest tasting reviewed the pull request: a round of it has its brief posted. */
export const reviewed = (state: State, repo: string, number: number): boolean =>
  batchesOf(state, repo, number).some((batch) => briefPosted(state, batch));

/**
 * Whether every check run and commit status of a head finished and passed. A head with none has
 * nothing to show it green by.
 */
export const checksGreen = (checks: readonly ReadCheck[]): boolean =>
  checks.length > 0 &&
  checks.every(({ conclusion }) => conclusion !== undefined && checkPassed(conclusion));

/**
 * When serve first read each pull request's newest head: GitHub gives no push time, so a newer head
 * starts the wait again. A restart of serve starts it again too, as do new settings, which make a
 * new intake.
 */
export const pushTimes = (): ((key: string, head: string, now: number) => number) => {
  const seen = new Map<string, { head: string; at: number }>();
  return (key, head, now) => {
    const kept = seen.get(key);
    if (kept?.head === head) return kept.at;
    seen.set(key, { head, at: now });
    return now;
  };
};
