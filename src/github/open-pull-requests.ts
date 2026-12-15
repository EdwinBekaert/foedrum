// The open pull requests of a target repository, untrusted: those opened by a login in `users`,
// newest first, each with the files it changes and their patches, for the `open-pull-requests`
// input of a brewer.

import { same } from '../engine/issue-claims.ts';
import type { OpenPullRequest } from '../engine/open-pull-requests-input.ts';
import { GitHubListedPullRequest, GitHubPullRequestFile } from '../schemas/github.ts';
import { checked, repoPath } from './answers.ts';
import { type GitHubReads, pageSize } from './reads.ts';

/**
 * Reads the open pull requests of `repo` opened by a login in `users`, newest first; the files of
 * a pull request opened by anyone else are never read. A read GitHub refuses fails, naming the
 * repository or the pull request.
 */
export const githubOpenPullRequests =
  (reads: GitHubReads, users: readonly string[]) =>
  async (repo: string, signal?: AbortSignal): Promise<OpenPullRequest[]> => {
    const path = `/repos/${repoPath(repo)}/pulls`;
    const what = `the open pull requests of ${repo}`;
    const items = await reads.pages(`${path}?state=open&per_page=${pageSize}`, what, signal);
    const opened = items
      .map((item) => checked(GitHubListedPullRequest, item, what))
      .flatMap((listed) => {
        const by = listed.user?.login;
        return by !== undefined && users.some((login) => same(login, by)) ? [{ listed, by }] : [];
      })
      .sort((a, b) => Date.parse(b.listed.created_at) - Date.parse(a.listed.created_at));
    const found: OpenPullRequest[] = [];
    for (const { listed, by } of opened) {
      const files = `the files of the pull request ${repo}#${listed.number}`;
      const changes = await reads.pages(
        `${path}/${listed.number}/files?per_page=${pageSize}`,
        files,
        signal,
      );
      found.push({
        number: listed.number,
        url: listed.html_url,
        title: listed.title,
        branch: listed.head.ref,
        by,
        body: listed.body ?? '',
        files: changes.map((change) => {
          const { filename, patch } = checked(GitHubPullRequestFile, change, files);
          return patch === undefined ? { path: filename } : { path: filename, patch };
        }),
      });
    }
    return found;
  };
