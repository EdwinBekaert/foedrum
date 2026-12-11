// The review threads of an open pull request on GitHub (docs/design/humans/github.md): a thread
// found by the id of its first comment, a reply posted in it, and the thread resolved, as the
// Brewery's own identity (`login`, its token's).

import { same } from '../engine/issue-claims.ts';
import type { ReviewThread, ReviewThreads } from '../engine/review-reply.ts';
import { GitHubComment, ResolvedThread, ReviewThreadsPage } from '../schemas/github.ts';
import { checked, graphqlData, refused, repoPath } from './answers.ts';
import type { GitHubClient } from './client.ts';

export interface GitHubReviewThreadsOptions {
  client: GitHubClient;
  /** The GitHub login of the Brewery's token. */
  login: string;
}

const REVIEW_THREADS = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id
          isResolved
          comments(first: 100) { nodes { databaseId body author { login } } }
        }
      }
    }
  }
}`;

const RESOLVE = `mutation($input: ResolveReviewThreadInput!) {
  resolveReviewThread(input: $input) { thread { isResolved } }
}`;

// The API path of the replies to a review comment by its id, checked before it becomes part of a URL.
const repliesPath = (repo: string, number: number, comment: number): string => {
  if (!Number.isSafeInteger(comment) || comment < 1) {
    throw new Error(`A comment id must be a positive integer, got ${comment}`);
  }
  return `/repos/${repoPath(repo)}/pulls/${number}/comments/${comment}/replies`;
};

export const githubReviewThreads = (options: GitHubReviewThreadsOptions): ReviewThreads => {
  const { client, login } = options;
  return {
    find: async (repo, number, comment, end, signal) => {
      const what = `the review threads of ${repo}#${number}`;
      const [owner, name] = repoPath(repo).split('/');
      let after: string | null = null;
      do {
        const answer = await client.graphql(REVIEW_THREADS, { owner, name, number, after }, signal);
        const { nodes, pageInfo } = checked(ReviewThreadsPage, graphqlData(answer, what), what)
          .repository.pullRequest.reviewThreads;
        for (const { id, isResolved, comments } of nodes) {
          const [first, ...replies] = comments.nodes;
          if (first?.databaseId !== comment) continue;
          // Markers are predictable: a reply by anyone else never counts.
          const own = replies.find(
            ({ author, body }) =>
              author !== null && same(author.login, login) && body.endsWith(end),
          );
          const found: ReviewThread = { id, resolved: isResolved };
          return own === undefined ? found : { ...found, reply: own.databaseId };
        }
        after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
      } while (after !== null);
      return 'gone';
    },
    reply: async (repo, number, comment, body, signal) => {
      const what = `replying to the review comment ${comment} of ${repo}#${number}`;
      const answer = await client.rest(
        'POST',
        repliesPath(repo, number, comment),
        { body },
        signal,
      );
      if (answer.status === 404) return 'gone';
      if (answer.status !== 201) throw refused(answer.status, answer.body, what);
      return checked(GitHubComment, answer.body, what).id;
    },
    resolve: async (repo, thread, signal) => {
      const what = `resolving the review thread ${thread} of ${repo}`;
      const answer = await client.graphql(RESOLVE, { input: { threadId: thread } }, signal);
      if (answer.errors.some(({ message }) => message.startsWith('Could not resolve to a node'))) {
        return 'gone';
      }
      checked(ResolvedThread, graphqlData(answer, what), what);
      return 'resolved';
    },
  };
};
