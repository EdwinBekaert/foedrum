// The shapes of a claimed pull request (`foedrum pr`) the tests of its claim share: what GitHub
// answers for it, and what `batch.ordered` records of it.

import type { PullRequestFacts } from '../../src/engine/pull-request-claims.ts';

/** The head a person approved, a full sha. */
export const APPROVED_HEAD = 'a1'.repeat(20);

/** A head the pull request moved to. */
export const MOVED_HEAD = 'b2'.repeat(20);

/** What GitHub answers for an open pull request at `head`, with `more` over its other facts. */
export const pullRequestFacts = (
  head: string = APPROVED_HEAD,
  more: Partial<PullRequestFacts> = {},
): PullRequestFacts => ({ state: 'open', head, base: 'main', author: 'bob', ...more });

/** What `batch.ordered` records of a pull request claimed at `head`. */
export const claimOrigin = (
  head: string = APPROVED_HEAD,
): { head: string; base: string; author: string } => {
  const { base, author } = pullRequestFacts(head);
  return { head, base, author };
};
