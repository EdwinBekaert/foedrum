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
    // A next page is asked from the last update read, not by its number: an issue edited between
    // two pages moves to the end, which shifts an unread one onto a page already read.
    let from = since;
    let page = 1;
    for (let read = 0; read < MOST_PAGES; read++) {
      const query = new URLSearchParams({
        state: 'all',
        sort: 'updated',
        direction: 'asc',
        since: from,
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
      // From a second before, since GitHub does not say it takes an update at that very time. A
      // whole page within that second moves nothing on, so only the page number gets past it.
      const last = found.at(-1) as UpdatedIssue;
      const next = new Date(Date.parse(last.updated) - 1000).toISOString();
      page = next === from ? page + 1 : 1;
      from = next;
    }
    return found;
  },
});
