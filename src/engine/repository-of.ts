// The repository a batch writes in, read from the folded state and the Brewery's list of
// repositories alone, so the pull request pairs can read it without loading the driver.

import { handedOverBy } from './evaluate-effects.ts';
import type { State } from './fold.ts';
import { recordedStocktake } from './stocktake-record.ts';
import { sameRepo } from './task-tree.ts';

/**
 * The repository an attempt of `batchId` writes in: a claimed issue's, a sub-order's,
 * or the only one of the Brewery for a Brewery order. Throws with the reason when there is none.
 */
export const repositoryOf = <R extends { readonly repo: string }>(
  state: State,
  batchId: string,
  repositories: readonly R[],
): R => {
  const repo = ownRepoOf(state, batchId);
  if (repo === undefined) {
    const [only] = repositories;
    if (only !== undefined && repositories.length === 1) return only;
    throw new Error(
      `batch ${batchId} names no repository, and the Brewery has ${repositories.length}`,
    );
  }
  const found = repositories.find((each) => sameRepo(each.repo, repo));
  if (found === undefined) {
    throw new Error(`batch ${batchId} writes in ${repo}, which the Brewery does not list`);
  }
  return found;
};

/**
 * The repository of `batchId`'s own: a claimed issue's, a sub-order's, the one a stocktake
 * recorded, or that of the batch whose handover opened its evaluation issue; undefined for any other
 * Brewery order, which has none.
 */
export const ownRepoOf = (state: State, batchId: string): string | undefined => {
  const batch = state.batches.get(batchId);
  if (batch === undefined) return undefined;
  // A Brewery issue that is a sub-order writes in its repository, with a parent batch or not.
  const own =
    batch.repo ?? state.subOrders.get(batch.issue)?.repo ?? recordedStocktake(state, batchId)?.repo;
  if (own !== undefined) return own;
  // The issue is newer than the batch that opened it, so this walk back ends.
  const origin = handedOverBy(state, batch.issue);
  return origin === undefined ? undefined : ownRepoOf(state, origin);
};
