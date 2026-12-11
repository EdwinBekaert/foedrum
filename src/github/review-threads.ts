// The review threads of an open pull request on GitHub (docs/design/humans/github.md): a thread
// found by the id of its first comment, a reply posted in it, and the thread resolved, as the
// Brewery's own identity (`login`, its token's).

import type { ReviewThreads } from '../engine/review-reply.ts';
import type { GitHubClient } from './client.ts';

export interface GitHubReviewThreadsOptions {
  client: GitHubClient;
  /** The GitHub login of the Brewery's token. */
  login: string;
}

export const githubReviewThreads = (_options: GitHubReviewThreadsOptions): ReviewThreads => ({
  find: async () => {
    throw new Error('not implemented');
  },
  reply: async () => {
    throw new Error('not implemented');
  },
  resolve: async () => {
    throw new Error('not implemented');
  },
});
