// The shapes of a claimed pull request (`foedrum pr`) the tests of its claim share: what GitHub
// answers for it, and what `batch.ordered` records of it.

import type { PullRequestFacts } from '../../src/engine/pull-request-claims.ts';

/** The head a person approved, a full sha. */
export const APPROVED_HEAD = 'a1'.repeat(20);

/** A head the pull request moved to. */
export const MOVED_HEAD = 'b2'.repeat(20);

/** The facts of a pull request with its head branch, which whoever opened it named. */
export type FactsWithBranch = PullRequestFacts & { branch: string };

/** What GitHub answers for an open pull request at `head`, with `more` over its other facts. */
export const pullRequestFacts = (
  head: string = APPROVED_HEAD,
  more: Partial<FactsWithBranch> = {},
): FactsWithBranch => ({
  state: 'open',
  head,
  base: 'main',
  author: 'bob',
  branch: 'feature/greet',
  ...more,
});

/** What `batch.ordered` records of a pull request claimed at `head`. */
export const claimOrigin = (
  head: string = APPROVED_HEAD,
): { head: string; base: string; author: string } => {
  const { base, author } = pullRequestFacts(head);
  return { head, base, author };
};
