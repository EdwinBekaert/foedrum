// The open pull requests of a target repository, untrusted: those opened by a login in `users`,
// newest first, each with the files it changes and their patches, for the `open-pull-requests`
// input of a brewer.

import type { OpenPullRequest } from '../engine/open-pull-requests-input.ts';
import type { GitHubReads } from './reads.ts';

/**
 * Reads the open pull requests of `repo` opened by a login in `users`, newest first; the files of
 * a pull request opened by anyone else are never read. A read GitHub refuses fails, naming the
 * repository or the pull request.
 */
export const githubOpenPullRequests =
  (_reads: GitHubReads, _users: readonly string[]) =>
  async (_repo: string, _signal?: AbortSignal): Promise<OpenPullRequest[]> => {
    throw new Error('not implemented');
  };
