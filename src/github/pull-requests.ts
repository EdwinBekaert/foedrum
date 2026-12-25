// The pull requests of the openPullRequest action on GitHub
// (docs/design/recipes/open-pull-request.md): found by their head branch among the pull requests
// the Brewery's own login opened, and opened through the REST API; a later round reads and updates
// the body only.

import type { BumpOrderReads } from '../engine/bump-orders.ts';
import type { GuestBriefHost } from '../engine/guest-brief.ts';
import type { BumpReads } from '../engine/guest-tasting.ts';
import { same } from '../engine/issue-claims.ts';
import type { FoundPullRequest, PullRequestHost } from '../engine/pull-request-actions.ts';
import type { PullRequestReads } from '../engine/pull-request-claims.ts';
import type { PullRequestDrafts } from '../engine/ready-for-review.ts';
import { pullRequestOf } from '../schemas/events.ts';
import {
  ConvertedToDraft,
  GitHubBumpPullRequest,
  GitHubClaimedPullRequest,
  GitHubListedBump,
  GitHubOpenedPullRequest,
  GitHubPullCommit,
  GitHubPullFile,
  GitHubPullFileChange,
  GitHubPullRequest,
  GitHubValidationErrors,
  MarkedReady,
} from '../schemas/github.ts';
import { checked, graphqlData, refused, repoPath } from './answers.ts';
import type { GitHubClient } from './client.ts';
import { type GitHubReads, pageSize } from './reads.ts';

export interface GitHubPullRequestsOptions {
  client: GitHubClient;
  reads: GitHubReads;
  /** The login gh uses, read once when first needed. */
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
  let login: Promise<string> | undefined;
  const ours = (): Promise<string> => {
    // A login that could not be read is asked again next time.
    login ??= options.login().catch((error: unknown) => {
      login = undefined;
      throw error;
    });
    return login;
  };
  return {
    // Every pull request of the branch, newest first as GitHub lists them, closed ones too: the
    // action decides which one is the batch's own.
    find: async (repo, head, signal, anyAuthor = false) => {
      const [owner] = repo.split('/');
      const query = new URLSearchParams({
        state: 'all',
        head: `${owner}:${head}`,
        per_page: String(pageSize),
      });
      const what = `the pull requests from ${head} in ${repo}`;
      const items = await reads.pages(`/repos/${repoPath(repo)}/pulls?${query}`, what, signal);
      const me = await ours();
      const found: FoundPullRequest[] = [];
      for (const item of items) {
        const listed = checked(GitHubOpenedPullRequest, item, what);
        // Only the Brewery's own unless asked for any author, from the repository itself: a fork's
        // branch can have any name.
        if (
          (anyAuthor || (listed.user !== null && same(listed.user.login, me))) &&
          listed.head.ref === head &&
          listed.head.repo !== null &&
          same(listed.head.repo.full_name, repo)
        ) {
          found.push({
            url: listed.html_url,
            open: listed.state === 'open',
            commit: listed.head.sha,
            ...(listed.draft === undefined ? {} : { draft: listed.draft }),
          });
        }
      }
      return found;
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
      // body already says a person reviews it first.
      const draftless = draft && answer.status === 422 && refusesDrafts(answer.body);
      if (draftless) answer = await ask(false);
      if (answer.status !== 201) throw refused(answer.status, answer.body, what);
      const url = checked(GitHubOpenedPullRequest, answer.body, what).html_url;
      return draftless ? { url, draftless: true } : url;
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

/**
 * What `foedrum pr` reads of a pull request: its state, its head commit and branch, its base branch
 * and the login that opened it, from `GET /repos/{owner}/{repo}/pulls/{n}`. Its title and body are
 * never read.
 */
export const githubPullRequestReads = (reads: GitHubReads): PullRequestReads => ({
  read: async (repo, number, signal) => {
    const what = `the pull request ${repo}#${number}`;
    const answer = await reads.get(`/repos/${repoPath(repo)}/pulls/${number}`, signal);
    if (answer.status !== 200) throw refused(answer.status, answer.body, what);
    const pull = checked(GitHubClaimedPullRequest, answer.body, what);
    const merged = pull.merged === true || (pull.merged_at ?? null) !== null;
    return {
      state: merged ? 'merged' : pull.state,
      head: pull.head.sha,
      branch: pull.head.ref,
      base: pull.base.ref,
      author: pull.user.login,
    };
  },
});

/**
 * The most commits or files of a pull request the Dependabot skip reads: a bump has few, and past
 * either no list is read and nothing proves it a bump. GitHub's list of a pull request's commits
 * stops at 250, so a higher cap would let commits it never gives go unread.
 */
export const MAX_BUMP_ITEMS = 250;

/**
 * What the Dependabot skip reads of a pull request: its author, the repositories of its head and
 * base, and its commits and files, which a pull request over `MAX_BUMP_ITEMS` of either gives none
 * of. Never its title or body.
 */
export const githubBumpReads =
  (reads: GitHubReads): BumpReads =>
  async (repo, number, signal) => {
    const what = `the pull request ${repo}#${number}`;
    const path = `/repos/${repoPath(repo)}/pulls/${number}`;
    const answer = await reads.get(path, signal);
    if (answer.status !== 200) throw refused(answer.status, answer.body, what);
    const pull = checked(GitHubBumpPullRequest, answer.body, what);
    const facts = {
      author: pull.user.login,
      headRepo: pull.head.repo?.full_name ?? '',
      baseRepo: pull.base.repo.full_name,
    };
    if (pull.commits > MAX_BUMP_ITEMS || pull.changed_files > MAX_BUMP_ITEMS) {
      return { ...facts, commits: [], files: [] };
    }
    const query = new URLSearchParams({ per_page: String(pageSize) });
    const commits = await reads.pages(`${path}/commits?${query}`, `the commits of ${what}`, signal);
    const files = await reads.pages(`${path}/files?${query}`, `the files of ${what}`, signal);
    return {
      ...facts,
      commits: commits.map((item) => {
        const commit = checked(GitHubPullCommit, item, `a commit of ${what}`);
        return {
          author: commit.author?.login ?? '',
          committer: commit.committer?.login ?? '',
          verified: commit.commit.verification.verified,
        };
      }),
      files: files.map((item) => checked(GitHubPullFile, item, `a file of ${what}`).filename),
    };
  };

/**
 * What serve reads to order a Dependabot bump (docs/design/intake/open-pull-requests.md): the open
 * pull requests of a repository, every page, and one pull request's head, base and bump facts, read
 * as `foedrum pr` and the driver read them. Titles and bodies are never read.
 */
export const githubBumpOrderReads = (reads: GitHubReads): BumpOrderReads => {
  const pull = githubPullRequestReads(reads);
  const bump = githubBumpReads(reads);
  return {
    list: async (repo, signal) => {
      const what = `the open pull requests of ${repo}`;
      const query = new URLSearchParams({ state: 'open', per_page: String(pageSize) });
      const items = await reads.pages(`/repos/${repoPath(repo)}/pulls?${query}`, what, signal);
      return items.map((item) => {
        const { number, user, head, draft } = checked(GitHubListedBump, item, what);
        return { number, author: user?.login, head: head.sha, draft };
      });
    },
    pull: pull.read,
    read: async (repo, number, signal) => ({
      ...(await pull.read(repo, number, signal)),
      facts: await bump(repo, number, signal),
    }),
  };
};

/**
 * The files `GET /repos/{owner}/{repo}/pulls/{n}/files` lists of a pull request, each with the lines
 * it adds and deletes: GitHub lists at most 3,000, which `reads.pages` reads page after page.
 */
export const githubPullRequestFiles =
  (reads: GitHubReads): GuestBriefHost['changedFiles'] =>
  async (repo, number, signal) => {
    const what = `the files of the pull request ${repo}#${number}`;
    const query = new URLSearchParams({ per_page: String(pageSize) });
    const path = `/repos/${repoPath(repo)}/pulls/${number}/files?${query}`;
    const files = await reads.pages(path, what, signal);
    return files.map((item) => {
      const { filename, additions, deletions } = checked(GitHubPullFileChange, item, what);
      return { path: filename, lines: additions + deletions };
    });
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
 * The draft state of the Brewery's pull requests on GitHub: read through REST, and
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
