// The pull requests of the openPullRequest action on GitHub (ADR 0071): found by their head branch
// among the pull requests the Brewery's own login opened, and opened through the REST API; a later
// round reads and updates the body only (ADR 0227).

import type { PullRequestHost } from '../engine/pull-request-actions.ts';
import type { PullRequestDrafts } from '../engine/ready-for-review.ts';
import { pullRequestOf } from '../schemas/events.ts';
import {
  ConvertedToDraft,
  GitHubOpenedPullRequest,
  GitHubPullRequest,
  GitHubValidationErrors,
  MarkedReady,
} from '../schemas/github.ts';
import { z } from '../schemas/zod.ts';
import { checked, graphqlData, refused, repoPath } from './answers.ts';
import type { GitHubClient } from './client.ts';
import type { GitHubReads } from './reads.ts';

export interface GitHubPullRequestsOptions {
  client: GitHubClient;
  reads: GitHubReads;
  /** The login gh uses, read once when first needed (ADR 0073). */
  login: () => Promise<string>;
}

/** Whether an error GitHub gave says the repository does not support draft pull requests. */
const noDrafts = ({ message }: { message: string }): boolean =>
  /draft pull requests are not supported/i.test(message);

/** Whether GitHub's 422 says the repository does not support draft pull requests. */
const refusesDrafts = (body: unknown): boolean => {
  const read = GitHubValidationErrors.safeParse(body);
  return read.success && read.data.errors.some(noDrafts);
};

export const githubPullRequests = (options: GitHubPullRequestsOptions): PullRequestHost => {
  const { client, reads } = options;
  // Read once, when first needed; read again after a read that failed.
  let known: Promise<string> | undefined;
  const loginOnce = (): Promise<string> => {
    known ??= options.login().catch((error: unknown) => {
      known = undefined;
      throw error;
    });
    return known;
  };
  return {
    // Stub (ADR 0507): the first pull request of the Brewery's login from the head, as before, with
    // no state and no head commit yet: those throw when read.
    find: async (repo, head, signal) => {
      const what = `looking for a pull request from ${head} in ${repo}`;
      const login = (await loginOnce()).toLowerCase();
      const [owner = ''] = repo.split('/');
      const query = `state=all&head=${encodeURIComponent(`${owner}:${head}`)}&per_page=10`;
      const answer = await reads.get(`/repos/${repoPath(repo)}/pulls?${query}`, signal);
      if (answer.status !== 200) throw refused(answer.status, answer.body, what);
      const own = checked(z.array(GitHubOpenedPullRequest), answer.body, what).find(
        (each) =>
          each.user?.login.toLowerCase() === login &&
          each.head.ref === head &&
          each.head.repo?.full_name.toLowerCase() === repo.toLowerCase(),
      );
      if (own === undefined) return [];
      return [
        {
          url: own.html_url,
          get open(): boolean {
            throw new Error('not implemented');
          },
          get commit(): string {
            throw new Error('not implemented');
          },
        },
      ];
    },
    open: async (repo, { head, base, title, body, draft = false }, signal) => {
      const what = `opening a pull request from ${head} in ${repo}`;
      const ask = (asDraft: boolean) =>
        client.rest(
          'POST',
          `/repos/${repoPath(repo)}/pulls`,
          { title, head, base, body, maintainer_can_modify: false, draft: asDraft },
          signal,
        );
      let answer = await ask(draft);
      // A repository that cannot have drafts (a private one on GitHub Free) gets it ready: the
      // body already says a person reviews it first (ADR 0167).
      if (draft && answer.status === 422 && refusesDrafts(answer.body)) answer = await ask(false);
      if (answer.status !== 201) throw refused(answer.status, answer.body, what);
      return checked(GitHubOpenedPullRequest, answer.body, what).html_url;
    },
    body: async (url, signal) => {
      const { repo, number } = pullRequestOf(url);
      const what = `the pull request ${repo}#${number}`;
      const answer = await reads.get(`/repos/${repoPath(repo)}/pulls/${number}`, signal);
      if (answer.status !== 200) throw refused(answer.status, answer.body, what);
      // GitHub answers null for a pull request with no body.
      return checked(GitHubPullRequest, answer.body, what).body ?? '';
    },
    update: async (url, body, signal) => {
      const { repo, number } = pullRequestOf(url);
      const what = `updating the body of the pull request ${repo}#${number}`;
      const path = `/repos/${repoPath(repo)}/pulls/${number}`;
      const answer = await client.rest('PATCH', path, { body }, signal);
      if (answer.status !== 200) throw refused(answer.status, answer.body, what);
    },
  };
};

export interface GitHubPullRequestDraftsOptions {
  client: GitHubClient;
  reads: GitHubReads;
}

const MARK_READY = `mutation($input: MarkPullRequestReadyForReviewInput!) {
  markPullRequestReadyForReview(input: $input) { pullRequest { isDraft } }
}`;

const TO_DRAFT = `mutation($input: ConvertPullRequestToDraftInput!) {
  convertPullRequestToDraft(input: $input) { pullRequest { isDraft } }
}`;

/**
 * The draft state of the Brewery's pull requests on GitHub (ADR 0350): read through REST, and
 * changed through GraphQL by the pull request's node id, since REST cannot change it.
 */
export const githubPullRequestDrafts = (
  options: GitHubPullRequestDraftsOptions,
): PullRequestDrafts => {
  const { client, reads } = options;
  const read = async (url: string, signal?: AbortSignal) => {
    const { repo, number } = pullRequestOf(url);
    const what = `the pull request ${repo}#${number}`;
    const answer = await reads.get(`/repos/${repoPath(repo)}/pulls/${number}`, signal);
    if (answer.status !== 200) throw refused(answer.status, answer.body, what);
    return { what, found: checked(GitHubPullRequest, answer.body, what) };
  };
  // The node id GraphQL names the pull request by.
  const nodeOf = async (url: string, signal?: AbortSignal) => {
    const { what, found } = await read(url, signal);
    if (found.node_id === undefined) throw new Error(`GitHub's answer to ${what} has no node id`);
    return { what, input: { pullRequestId: found.node_id } };
  };
  return {
    isDraft: async (url, signal) => (await read(url, signal)).found.draft === true,
    markReady: async (url, signal) => {
      const { what, input } = await nodeOf(url, signal);
      const marking = `marking ${what} ready for review`;
      checked(
        MarkedReady,
        graphqlData(await client.graphql(MARK_READY, { input }, signal), marking),
        marking,
      );
    },
    markDraft: async (url, signal) => {
      const { what, input } = await nodeOf(url, signal);
      const turning = `turning ${what} back into a draft`;
      const answer = await client.graphql(TO_DRAFT, { input }, signal);
      // A repository that cannot have drafts (a private one on GitHub Free) keeps it ready.
      if (answer.errors.some(noDrafts)) return 'draftless';
      checked(ConvertedToDraft, graphqlData(answer, turning), turning);
      return 'draft';
    },
  };
};
