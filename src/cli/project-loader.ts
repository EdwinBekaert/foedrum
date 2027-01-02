// Reads a repository's own recipes, brewers and lenses from git at the commits the batches record,
// into what the shelf of every setup answers from (docs/design/recipes/recipes.md). Run before the
// engine decides anything for a batch, since a decision reads no file.

import { type Batch, foldedBatch, type State } from '../engine/fold.ts';
import { ownFilesAsked } from '../engine/project-shelf.ts';
import type { Asked } from '../engine/recipes.ts';
import { askedOf, type Repositories } from '../engine/shelf.ts';
import { recordedStocktake } from '../engine/stocktake-record.ts';
import { firstLineOf, messageOf } from '../platform/errors.ts';
import { worktreeClonePath } from '../workspace/attempt-worktrees-git.ts';
import type { Git } from '../workspace/git.ts';
import { projectFilesReader } from '../workspace/project-files-git.ts';
import { repositoryIn, type ServeSetup } from './serve-config.ts';

/**
 * The repository and commit whose own files `batch` works with, when they count for it: the files
 * it recorded counting at its choice, or a stocktake's that recorded its commit when `counts` says
 * the repository's files count.
 */
export function filesWanted(
  state: State,
  batch: Batch,
  repositories: Repositories,
  counts: (repo: string) => boolean,
): { repo: string; commit: string } | undefined {
  // A pull request's guest tasting reads nothing of the repository.
  if (batch.lane.kind === 'cancelled' || batch.claimedPullRequest !== undefined) return undefined;
  const { repo, commit } = askedOf(state, batch.id, repositories);
  if (repo === undefined || commit === undefined) return undefined;
  // A stocktake of a Brewery with several repositories chose no files when it was routed.
  const stocktake = batch.projectFiles === undefined && recordedStocktake(state, batch.id);
  return batch.projectFiles === true || (stocktake && counts(repo)) ? { repo, commit } : undefined;
}

/** A commit whose files could not be read, and why. */
export interface UnreadCommit {
  commit: string;
  why: string;
}

const saidUnread = ({ commit, why }: UnreadCommit): string =>
  `its files at ${commit} cannot be read: ${why}`;

export interface ProjectLoader {
  /**
   * Reads the files each batch of `state` that is not cancelled works with, at the commit it
   * records, and notes the batches whose files cannot be read.
   */
  readFor(state: State, signal?: AbortSignal): Promise<void>;
  /** `readFor` for the batch `batchId` alone: a stocktake just recorded its commit. */
  readOf(state: State, batchId: string, signal?: AbortSignal): Promise<void>;
  /**
   * Reads the files the shelf answers `asked` from, when those are a repository's own; why it
   * cannot, when it cannot. For one attempt's session, asked at the commit that attempt was
   * scheduled under, which its batch may have left or ended since.
   */
  readAsked(asked: Asked): Promise<string | undefined>;
  /** Why the files of a batch are not at hand, when they are not: it waits until they are. */
  unread(state: State, batchId: string): string | undefined;
  /** What the latest read of the files of a batch failed on, when it did. */
  failure(batchId: string): UnreadCommit | undefined;
  /** `baseOf` that also reads the files at the base it gives, for the choice that records it. */
  pinning(
    baseOf: (repo: string, signal?: AbortSignal) => Promise<string>,
  ): (repo: string, signal?: AbortSignal) => Promise<string>;
}

/**
 * Says with `say` that a batch, by the name `called`, waits for its files, once for each reason:
 * given what `unread` says of it at each tick.
 */
export function waitSayer(
  say: (line: string) => void,
): (batchId: string, called: string, why: string | undefined) => void {
  const waiting = new Map<string, string>();
  return (batchId, called, why) => {
    if (why === waiting.get(batchId)) return;
    if (why === undefined) waiting.delete(batchId);
    else {
      waiting.set(batchId, why);
      say(`${called} waits: ${why}`);
    }
  };
}

/** What the loader reads of serve's setup; with no `recipes`, no repository's switch is on. */
type LoaderSetup = Pick<ServeSetup, 'repositories' | 'workRoot' | 'projects'> &
  Partial<Pick<ServeSetup, 'recipes'>>;

/** The loader of the setup `setup()` gives, which reads through `git`. */
export function projectLoader(git: Git, setup: () => LoaderSetup): ProjectLoader {
  const read = projectFilesReader(git);
  let unreadBy = new Map<string, UnreadCommit>();
  const counts = (repo: string): boolean => setup().recipes?.projectFiles?.(repo) === true;
  const wantedBy = (state: State, batch: Batch) =>
    filesWanted(state, batch, setup().repositories, counts);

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

  /** Reads the files of `own`; why it could not, when it could not. */
  const readOwn = async (
    { repo, commit }: { repo: string; commit: string },
    signal?: AbortSignal,
  ): Promise<UnreadCommit | undefined> => {
    // Nothing can be read of a repository that was removed from the settings, at any later tick.
    if (repositoryIn(setup(), repo) === undefined) {
      const why = `${repo} is not under repositories in foedrum.jsonc: put it back there`;
      return { commit, why };
    }
    try {
      await pin(repo, commit, signal);
      return undefined;
    } catch (error) {
      signal?.throwIfAborted();
      return { commit, why: firstLineOf(messageOf(error)) };
    }
  };

  /** Reads the files `batch` works with; why it could not, when it could not. */
  const readBatch = async (
    state: State,
    batch: Batch,
    signal?: AbortSignal,
  ): Promise<UnreadCommit | undefined> => {
    const own = wantedBy(state, batch);
    return own === undefined ? undefined : readOwn(own, signal);
  };

  return {
    readFor: async (state, signal) => {
      // Started together: the reader reads a commit once, whichever batches work with it.
      const reasons = await Promise.all(
        [...state.batches.values()].map(
          async (batch) => [batch.id, await readBatch(state, batch, signal)] as const,
        ),
      );
      unreadBy = new Map(
        reasons.flatMap(([id, why]) => (why === undefined ? [] : [[id, why] as const])),
      );
    },
    readOf: async (state, batchId, signal) => {
      const why = await readBatch(state, foldedBatch(state, batchId), signal);
      if (why === undefined) unreadBy.delete(batchId);
      else unreadBy.set(batchId, why);
    },
    readAsked: async (asked) => {
      const own = ownFilesAsked(asked, counts);
      const failed = own === undefined ? undefined : await readOwn(own);
      return failed && saidUnread(failed);
    },
    failure: (batchId) => unreadBy.get(batchId),
    unread: (state, batchId) => {
      const known = unreadBy.get(batchId);
      if (known !== undefined) return saidUnread(known);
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
