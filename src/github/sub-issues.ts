// The Brewery's sub-issues and "blocked by" links on GitHub, through the REST calls
// docs/design/intake/trackers.md records: every call under the API version they were tried with,
// and the other issue named by its REST id, never its number. An add is not idempotent: a
// repeat answers 422, which is a refusal here like any other; the caller reads the list.

import { same } from '../engine/issue-claims.ts';
import type { BreweryIssue, LinkedIssue, SubIssues } from '../engine/sub-issues.ts';
import { GitHubIssueWithId, GitHubLinkedIssue } from '../schemas/github.ts';
import { checked, expect, issuePath, repoOfUrl, repoPath, saysDeleted } from './answers.ts';
import type { GitHubClient } from './client.ts';
import { openedIssuesQuery } from './opened-issues.ts';
import { createGitHubReads, pageSize } from './reads.ts';

/** The API version these calls were tried under. */
export const SUB_ISSUES_API_VERSION = '2026-03-10';

export interface GitHubSubIssuesOptions {
  client: GitHubClient;
  /** The Brewery's repository, `owner/name`. */
  brewery: string;
  /** The GitHub login gh uses: only the issues it opened are found. */
  login: string;
}

const breweryIssue = (body: unknown, what: string): BreweryIssue => {
  const { number, id } = checked(GitHubIssueWithId, body, what);
  return { number, id };
};

export const githubSubIssues = (options: GitHubSubIssuesOptions): SubIssues => {
  const { brewery, login } = options;
  // Every request under the version, reads too, with a conditional cache of their own.
  const client: GitHubClient = {
    ...options.client,
    rest: (method, path, body, signal, headers) =>
      options.client.rest(method, path, body, signal, {
        ...headers,
        'x-github-api-version': SUB_ISSUES_API_VERSION,
      }),
  };
  const reads = createGitHubReads(client);
  const root = `/repos/${repoPath(brewery)}/issues`;
  const list = async <T>(
    path: string,
    what: string,
    read: (item: unknown, what: string) => T,
    signal?: AbortSignal,
  ): Promise<T[]> =>
    (await reads.pages(`${path}?per_page=${pageSize}`, what, signal)).map((item) =>
      read(item, what),
    );
  const linkedIssue = (item: unknown, what: string): LinkedIssue => {
    const { number, id, repository_url } = checked(GitHubLinkedIssue, item, what);
    const repo = repoOfUrl(repository_url, what);
    return { number, id, ...(same(repo, brewery) ? {} : { repo }) };
  };
  const add = async (path: string, body: unknown, what: string, signal?: AbortSignal) => {
    expect(await client.rest('POST', path, body, signal), 201, what);
  };
  return {
    // The issues its own login opened, closed ones too: a sub-issue is found once a merge closed it.
    findIssue: async (marker, signal, orderedAt) => {
      const what = `the issues ${login} opened in ${brewery}`;
      const path = `${root}?${openedIssuesQuery(login, orderedAt)}`;
      for (const item of await reads.pages(path, what, signal)) {
        const issue = checked(GitHubIssueWithId, item, what);
        const author = issue.user?.login;
        if (issue.pull_request !== undefined || author === undefined || !same(author, login))
          continue;
        if (issue.body?.includes(marker) === true) return { number: issue.number, id: issue.id };
      }
      return undefined;
    },
    openIssue: async (title, body, labels, signal) => {
      const what = `opening an issue in ${brewery}`;
      const answer = await client.rest('POST', root, { title, body, labels: [...labels] }, signal);
      return breweryIssue(expect(answer, 201, what).body, what);
    },
    subIssues: async (parent, signal) =>
      list(
        `${issuePath(brewery, parent)}/sub_issues`,
        `the sub-issues of ${brewery}#${parent}`,
        breweryIssue,
        signal,
      ),
    addSubIssue: async (parent, childId, signal) =>
      add(
        `${issuePath(brewery, parent)}/sub_issues`,
        { sub_issue_id: childId },
        `adding the issue with id ${childId} as a sub-issue of ${brewery}#${parent}`,
        signal,
      ),
    blockedBy: async (issue, signal) =>
      list(
        `${issuePath(brewery, issue)}/dependencies/blocked_by`,
        `the issues ${brewery}#${issue} is blocked by`,
        linkedIssue,
        signal,
      ),
    linkable: async (repo = brewery, number, signal) => {
      const what = `the issue ${repo}#${number}`;
      const answer = await client.rest('GET', issuePath(repo, number), undefined, signal);
      if (saysDeleted(answer.status, answer.body)) return 'deleted';
      const { id, state } = checked(GitHubIssueWithId, expect(answer, 200, what).body, what);
      return { id, open: state === 'open' };
    },
    addBlockedBy: async (issue, blockerId, signal) =>
      add(
        `${issuePath(brewery, issue)}/dependencies/blocked_by`,
        { issue_id: blockerId },
        `marking ${brewery}#${issue} blocked by the issue with id ${blockerId}`,
        signal,
      ),
  };
};
