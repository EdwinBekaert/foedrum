// `foedrum rewind <issue> <step> owner/name=<commit>`: each commit a person typed, short or full,
// resolved to its full sha in that repository's clone before the rewind is recorded (ADR 0459).

import type { Git } from '../workspace/git.ts';

/** A repository and the commit typed for it: at least 7 hex characters, or a full sha. */
export type RewindCommit = readonly [repo: string, commit: string];

/** Each repository with its full sha, or why the rewind is refused and nothing is recorded. */
export type ResolvedCommits = { commits: [repo: string, sha: string][] } | { refused: string };

export interface RewindCommitSources {
  git: Git;
  /** The clone of `repo` as serve finds it; undefined when the Brewery's files do not name it. */
  cloneOf: (repo: string) => string | undefined;
  /** Whether a clone is there on disk. */
  exists: (path: string) => boolean;
}

/** Resolves each commit in its repository's clone; the first one git cannot resolve refuses all. */
export const resolveRewindCommits = async (
  _commits: readonly RewindCommit[],
  _sources: RewindCommitSources,
): Promise<ResolvedCommits> => {
  throw new Error('not implemented');
};
