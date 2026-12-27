// What `foedrum show` reads of GitHub: an issue, a pull request with its checks, reviews and
// changed files, and a repository's open pull requests. Anyone may have written what it reads,
// checked field by field.

import {
  GitHubPullRequestFile,
  GitHubShownIssue,
  GitHubShownPullRequest,
} from '../schemas/github.ts';
import { checked, expect, issuePath, labelNames, repoPath } from './answers.ts';
import { githubCheckReader } from './checks.ts';
import type { GitHubClient } from './client.ts';
import { githubBumpOrderReads } from './pull-requests.ts';
import { type GitHubReads, pageSize } from './reads.ts';
import { githubReviewReader } from './reviews.ts';

export const githubShowReads = (reads: GitHubReads, client: GitHubClient) => {
  const get = async (path: string, what: string): Promise<unknown> =>
    expect(await reads.get(path), 200, what).body;
  return {
    /** Issue `number`, or the entry of a pull request among the issues. */
    issue: async (repo: string, number: number) => {
      const what = `${repo}#${number}`;
      const found = checked(GitHubShownIssue, await get(issuePath(repo, number), what), what);
      const { title, state, labels } = found;
      const isPull = found.pull_request !== undefined;
      return { title, state, labels: labelNames(labels), isPull };
    },
    pullRequest: async (repo: string, number: number) => {
      const what = `the pull request ${repo}#${number}`;
      const body = await get(`/repos/${repoPath(repo)}/pulls/${number}`, what);
      const pull = checked(GitHubShownPullRequest, body, what);
      return {
        url: pull.html_url,
        title: pull.title,
        state: pull.merged === true ? 'merged' : pull.state,
        draft: pull.draft === true,
        mergeable: pull.mergeable,
        labels: labelNames(pull.labels),
        head: pull.head.sha,
        changedFiles: pull.changed_files,
      };
    },
    /** The check runs and commit statuses on `head` of the pull request at `url`. */
    checks: githubCheckReader(reads, client).checks,
    /** Oldest first. */
    reviews: githubReviewReader(reads).reviews,
    files: async (repo: string, number: number) => {
      const what = `the files of the pull request ${repo}#${number}`;
      const path = `/repos/${repoPath(repo)}/pulls/${number}/files?per_page=${pageSize}`;
      const items = await reads.pages(path, what);
      return items.map((item) => checked(GitHubPullRequestFile, item, what));
    },
    /** Each open pull request of `repo`, with its number and whether it is a draft. */
    open: githubBumpOrderReads(reads).list,
  };
};

export type ShowReads = ReturnType<typeof githubShowReads>;
