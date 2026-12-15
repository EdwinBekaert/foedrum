// The `open-pull-requests` input of a brewer that judges an order against the work in flight: the
// open pull requests of the order's target repository opened by a login in `users`, built from what
// the host listed and the fold, with no model.

import type { Batch, State } from './fold.ts';

/** An open pull request of a target repository as the host lists it, untrusted. */
export interface OpenPullRequest {
  number: number;
  url: string;
  title: string;
  /** Its head branch. */
  branch: string;
  /** Its opener's login. */
  by: string;
  body: string;
  /** The files it changes, each with its patch when the host gives one. */
  files: readonly { path: string; patch?: string }[];
}

/** The text a brewer reads as its `open-pull-requests` input. */
export interface OpenPullRequestsInput {
  text: string;
}

/** The most of a pull request's body its entry holds, in UTF-8 bytes. */
export const MAX_PULL_REQUEST_BODY_BYTES = 1024;

/** The most of a pull request's paths and patches its entry holds, in UTF-8 bytes. */
export const MAX_PULL_REQUEST_PATCH_BYTES = 4 * 1024;

/** The most the whole list holds, in UTF-8 bytes. */
export const MAX_OPEN_PULL_REQUESTS_BYTES = 64 * 1024;

/**
 * The list of `pulls`, in their order: those opened by a login in `users`, never the batch's own,
 * each with its title, branch, opener, body and changes cut to their limits, and the Brewery issue
 * of the batch it belongs to when it is one of the Brewery's own. Undefined for a batch that is no
 * claimed order.
 */
export const openPullRequestsInput = (
  _state: State,
  _batch: Batch,
  _pulls: readonly OpenPullRequest[],
  _users: readonly string[] | undefined,
): OpenPullRequestsInput | undefined => {
  throw new Error('not implemented');
};
