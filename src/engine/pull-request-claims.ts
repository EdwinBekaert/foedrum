// What `foedrum pr` reads of a pull request it claims, and the check the driver runs before each
// attempt of such a batch: the head a person approved is the head the brewers read.

import type { PullRequestOrigin } from '../schemas/events.ts';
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
  /** Its head branch, which whoever pushed it named. */
  branch: string;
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
  reads: PullRequestReads;
}

/**
 * The recipe a claimed pull request's batch brews with: someone else wrote the pull request, so
 * only a recipe that reviews it may brew it, never one that builds code from what its author wrote.
 */
export const PULL_REQUEST_RECIPE = 'guest-tasting';

/**
 * The web URL a claimed pull request's end is recorded under. The reads ignore its host: they go
 * to the Brewery's own GitHub.
 */
export const claimedPullRequestUrl = (repo: string, number: number): string =>
  `https://github.com/${repo}/pull/${number}`;

/** The pull request `batch` claimed, with its URL: none for a batch of a claimed issue. */
export const claimedPullRequestOf = ({
  repo,
  issue,
  claimedPullRequest,
}: Batch): (PullRequestOrigin & { url: string }) | undefined =>
  claimedPullRequest === undefined || repo === undefined
    ? undefined
    : { ...claimedPullRequest, url: claimedPullRequestUrl(repo, issue) };

/** The URL of the pull request `batch` claimed, in a list that is empty for none. */
export const claimedPullRequestsOf = (batch: Batch): string[] => {
  const claimed = claimedPullRequestOf(batch);
  return claimed === undefined ? [] : [claimed.url];
};

export const createPullRequestHeadCheck =
  ({ reads }: PullRequestHeadCheckOptions): PullRequestHeadCheck =>
  async ({ repo, issue, claimedPullRequest }, signal) => {
    if (claimedPullRequest === undefined || repo === undefined) return undefined;
    const { head } = await reads.read(repo, issue, signal);
    return head === claimedPullRequest.head
      ? undefined
      : { approved: claimedPullRequest.head, now: head };
  };
