// The repository a batch writes in, read from the folded state and the Brewery's list of
// repositories alone, so the pull request pairs can read it without loading the driver.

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
 * The repository of `batchId`'s own: a claimed issue's, a sub-order's, or the one a stocktake
 * recorded; undefined for any other Brewery order, which has none.
 */
export const ownRepoOf = (state: State, batchId: string): string | undefined => {
  const batch = state.batches.get(batchId);
  if (batch === undefined) return undefined;
  // A Brewery issue that is a sub-order writes in its repository, with a parent batch or not.
  return (
    batch.repo ?? state.subOrders.get(batch.issue)?.repo ?? recordedStocktake(state, batchId)?.repo
  );
};
