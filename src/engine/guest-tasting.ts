// The guest-tasting recipe's one decision of its own: whether a claimed pull request is a proven
// same-repository Dependabot bump, the only pull request whose Tasters are skipped. The facts are
// GitHub's, never the pull request's title or body: whoever opens a pull request writes those.

/** One commit of the pull request, as GitHub names its committer and says it signed it. */
export interface BumpCommit {
  /** The login GitHub gives the commit's committer. */
  committer: string;
  /** Whether GitHub verified the commit's signature. */
  verified: boolean;
}

/** What GitHub says of a claimed pull request, which the Dependabot skip is decided from. */
export interface BumpFacts {
  /** The login that opened the pull request. */
  author: string;
  /** The `owner/name` of the repository its head branch lives in. */
  headRepo: string;
  /** The `owner/name` of the repository it merges into. */
  baseRepo: string;
  /** Every commit of the pull request. */
  commits: readonly BumpCommit[];
  /** The path of every file it changes, from the repository's root. */
  files: readonly string[];
}

/**
 * Whether the Tasters of a claimed pull request are skipped: only when every condition holds, so a
 * fact GitHub does not give, or gives in part, never skips them.
 */
export function skipsTasters(_facts: BumpFacts): boolean {
  throw new Error('not implemented');
}
