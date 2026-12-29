// The reads of the issues that may name a pull request a review missed, through conditional reads,
// so a repository nothing changed in costs no rate limit. Each body is untrusted input.

import type { MissReader, UpdatedIssue } from '../engine/review-misses.ts';
import { GitHubPage, GitHubUpdatedIssue } from '../schemas/github.ts';
import { checked, refused, repoPath } from './answers.ts';
import { type GitHubReads, pageSize } from './reads.ts';

/** The most pages of one repository one pass reads; the next pass goes on after them. */
const MOST_PAGES = 10;

export const githubMissReader = (reads: GitHubReads): MissReader => ({
  updated: async (repo, since, signal) => {
    const what = `the issues of ${repo} updated since ${since}`;
    const found: UpdatedIssue[] = [];
    for (let page = 1; page <= MOST_PAGES; page++) {
      const query = new URLSearchParams({
        state: 'all',
        sort: 'updated',
        direction: 'asc',
        since,
        per_page: String(pageSize),
        page: String(page),
      });
      const answer = await reads.get(`/repos/${repoPath(repo)}/issues?${query}`, signal);
      if (answer.status !== 200) throw refused(answer.status, answer.body, what);
      const items = checked(GitHubPage, answer.body, what);
      for (const item of items) {
        const issue = checked(GitHubUpdatedIssue, item, what);
        found.push({
          number: issue.number,
          // A deleted account is nobody, so its issue names no miss.
          author: issue.user?.login ?? '',
          created: new Date(issue.created_at).toISOString(),
          updated: new Date(issue.updated_at ?? issue.created_at).toISOString(),
          body: issue.pull_request === undefined ? (issue.body ?? '') : '',
        });
      }
      if (items.length < pageSize) break;
    }
    return found;
  },
});
