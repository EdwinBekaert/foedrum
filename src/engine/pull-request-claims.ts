// What `foedrum pr` reads of a pull request it claims, and the check the driver runs before each
// attempt of such a batch: the head a person approved is the head the brewers read.

import type { Batch } from './fold.ts';
import type { PullRequestState } from './issue-claims.ts';

/**
 * A pull request as GitHub says it stands now. The title and body are never read: whoever opened
 * the pull request writes them.
 */
export interface PullRequestFacts {
  state: PullRequestState;
  /** The full sha of its head commit. */
  head: string;
  /** The branch it merges into. */
  base: string;
  /** The login that opened it. */
  author: string;
}

/** The reads `foedrum pr` makes on the code host `foedrum.jsonc` names. */
export interface PullRequestReads {
  /** The pull request `number` of `repo`; rejects when GitHub does not answer with one. */
  read(repo: string, number: number, signal?: AbortSignal): Promise<PullRequestFacts>;
}

/** The head a claimed pull request had when a person approved it, and the one it has now. */
export interface HeadMoved {
  approved: string;
  now: string;
}

/**
 * What moved on the pull request `batch` claimed since it was approved: its head, or undefined
 * when it did not move or the batch claimed no pull request. A read that fails rejects.
 */
export type PullRequestHeadCheck = (
  batch: Batch,
  signal?: AbortSignal,
) => Promise<HeadMoved | undefined>;

export interface PullRequestHeadCheckOptions {
  reads: Pick<PullRequestReads, 'read'>;
}

export const createPullRequestHeadCheck = (
  _options: PullRequestHeadCheckOptions,
): PullRequestHeadCheck => {
  throw new Error('not implemented');
};
