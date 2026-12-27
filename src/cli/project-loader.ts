// Reads a repository's own recipes, brewers and lenses from git at the commits the batches record,
// into what the shelf of every setup answers from (docs/design/recipes/recipes.md). Run before the
// engine decides anything for a batch, since a decision reads no file.

import type { Batch, State } from '../engine/fold.ts';
import { askedOf } from '../engine/shelf.ts';
import { recordedStocktake } from '../engine/stocktake-record.ts';
import { firstLineOf, messageOf } from '../platform/errors.ts';
import { worktreeClonePath } from '../workspace/attempt-worktrees-git.ts';
import type { Git } from '../workspace/git.ts';
import { projectFilesReader } from '../workspace/project-files-git.ts';
import { repositoryIn, type ServeSetup } from './serve-config.ts';

export interface ProjectLoader {
  /**
   * Reads the files each batch of `state` that is not cancelled works with, at the commit it
   * records, and notes the batches whose files cannot be read.
   */
  readFor(state: State, signal?: AbortSignal): Promise<void>;
  /** Why the files of a batch are not at hand, when they are not: it waits until they are. */
  unread(state: State, batchId: string): string | undefined;
  /** `baseOf` that also reads the files at the base it gives, for the choice that records it. */
  pinning(
    baseOf: (repo: string, signal?: AbortSignal) => Promise<string>,
  ): (repo: string, signal?: AbortSignal) => Promise<string>;
}

/** The loader of the setup `setup()` gives, which reads through `git`. */
export function projectLoader(git: Git, setup: () => ServeSetup): ProjectLoader {
  const read = projectFilesReader(git);
  let unreadBy = new Map<string, string>();
  const counts = (repo: string): boolean => setup().recipes.projectFiles?.(repo) === true;

  /** The repository and commit whose files the batch works with, when they count for it. */
  const wantedBy = (state: State, batch: Batch): { repo: string; commit: string } | undefined => {
    // A pull request's guest tasting reads nothing of the repository.
    if (batch.lane.kind === 'cancelled' || batch.claimedPullRequest !== undefined) return undefined;
    const { repo, commit } = askedOf(state, batch.id, setup().repositories);
    if (repo === undefined || commit === undefined) return undefined;
    // A stocktake of a Brewery with several repositories chose no files when it was routed.
    const stocktake = batch.projectFiles === undefined && recordedStocktake(state, batch.id);
    return batch.projectFiles === true || (stocktake && counts(repo))
      ? { repo, commit }
      : undefined;
  };

  /**
   * Reads the files of `repo` at `commit`, unless they are read already; rejects with why it cannot,
   * and leaves the commit marked unread.
   */
  const pin = async (repo: string, commit: string, signal?: AbortSignal): Promise<void> => {
    const current = setup();
    const { projects } = current;
    const repository = repositoryIn(current, repo);
    if (projects === undefined || repository === undefined) return;
    if (projects.get(repo, commit) !== undefined) return;
    try {
      const clone = worktreeClonePath(current.workRoot, repository);
      projects.set(repo, commit, await read(clone, commit, signal));
    } catch (error) {
      if (signal?.aborted !== true) projects.fail(repo, commit, firstLineOf(messageOf(error)));
      throw error;
    }
  };

  return {
    readFor: async (state, signal) => {
      const unread = new Map<string, string>();
      // Started together: the reader reads a commit once, whichever batches work with it.
      await Promise.all(
        [...state.batches.values()].map(async (batch) => {
          const own = wantedBy(state, batch);
          if (own === undefined) return;
          try {
            await pin(own.repo, own.commit, signal);
          } catch (error) {
            signal?.throwIfAborted();
            const why = firstLineOf(messageOf(error));
            unread.set(batch.id, `its files at ${own.commit} cannot be read: ${why}`);
          }
        }),
      );
      unreadBy = unread;
    },
    unread: (state, batchId) => {
      const known = unreadBy.get(batchId);
      if (known !== undefined) return known;
      // A batch that came to want files since they were last read, a stocktake that recorded its
      // commit, waits for the next read rather than run with the Brewery's.
      const batch = state.batches.get(batchId);
      const own = batch === undefined ? undefined : wantedBy(state, batch);
      return own === undefined || setup().projects?.get(own.repo, own.commit) !== undefined
        ? undefined
        : `its files at ${own.commit} are not read yet`;
    },
    pinning: (baseOf) => async (repo, signal) => {
      const base = await baseOf(repo, signal);
      if (counts(repo)) await pin(repo, base, signal);
      return base;
    },
  };
}
