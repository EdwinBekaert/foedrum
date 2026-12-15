// The Brewery's issues a schedule opens and reads on GitHub: those labelled recipe:<recipe>, open or
// closed, through conditional reads, and the opening of the next one with its label. Everything it
// reads is untrusted input, checked field by field.

import type { ScheduleIssues } from '../engine/schedules.ts';
import { GitHubIssue, GitHubListedIssue } from '../schemas/github.ts';
import { checked, refused, repoPath } from './answers.ts';
import type { GitHubClient } from './client.ts';
import { type GitHubReads, pageSize } from './reads.ts';

/** `kind` names the issues in a refusal to open one; without it, their label does. */
export const githubScheduleIssues = (
  reads: GitHubReads,
  client: GitHubClient,
  brewery: string,
  kind?: string,
): ScheduleIssues => {
  const root = `/repos/${repoPath(brewery)}/issues`;
  return {
    list: async (label, signal) => {
      const what = `the issues labelled ${label} in ${brewery}`;
      const query = new URLSearchParams({
        labels: label,
        state: 'all',
        per_page: String(pageSize),
      });
      const items = await reads.pages(`${root}?${query}`, what, signal);
      return items
        .map((item) => checked(GitHubListedIssue, item, what))
        .filter((issue) => issue.pull_request === undefined)
        .map((issue) => ({
          number: issue.number,
          title: issue.title ?? '',
          state: issue.state,
          created: issue.created_at,
        }));
    },
    open: async (label, title, body, signal) => {
      const what = `opening the ${kind ?? label} issue in ${brewery}`;
      const answer = await client.rest('POST', root, { title, body, labels: [label] }, signal);
      if (answer.status !== 201) throw refused(answer.status, answer.body, what);
      return checked(GitHubIssue, answer.body, what).number;
    },
  };
};
