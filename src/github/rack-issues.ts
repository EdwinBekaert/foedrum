// The Brewery's rack and learning issues on GitHub (docs/design/engine/drivers.md): those labelled
// recipe:rack and recipe:repitch, open or closed, through conditional reads, and the opening of the
// next one with its label. Everything it reads is untrusted input, checked field by field.

import {
  LEARNING_LABEL,
  type LearningIssue,
  type LearningIssues,
  RACK_LABEL,
  type RackIssues,
} from '../engine/rack-schedule.ts';
import { GitHubIssue, GitHubListedIssue } from '../schemas/github.ts';
import { checked, refused, repoPath } from './answers.ts';
import type { GitHubClient } from './client.ts';
import { type GitHubReads, pageSize } from './reads.ts';

/** The Brewery's issues labelled `label`, and the opening of the next; `kind` names it in a refusal. */
const labelledIssues = (
  reads: GitHubReads,
  client: GitHubClient,
  brewery: string,
  label: string,
  kind: string,
) => {
  const root = `/repos/${repoPath(brewery)}/issues`;
  return {
    list: async (signal?: AbortSignal): Promise<LearningIssue[]> => {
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
        .map((issue) => ({ number: issue.number, state: issue.state, created: issue.created_at }));
    },
    open: async (title: string, body: string, signal?: AbortSignal): Promise<number> => {
      const what = `opening the ${kind} issue in ${brewery}`;
      const answer = await client.rest('POST', root, { title, body, labels: [label] }, signal);
      if (answer.status !== 201) throw refused(answer.status, answer.body, what);
      return checked(GitHubIssue, answer.body, what).number;
    },
  };
};

/** The Brewery's learning issues on GitHub: those labelled recipe:repitch, and the opening of the next. */
export const githubLearningIssues = (
  reads: GitHubReads,
  client: GitHubClient,
  brewery: string,
): LearningIssues => labelledIssues(reads, client, brewery, LEARNING_LABEL, 'learning');

export const githubRackIssues = (
  reads: GitHubReads,
  client: GitHubClient,
  brewery: string,
): RackIssues => {
  const { list, open } = labelledIssues(reads, client, brewery, RACK_LABEL, 'rack');
  return {
    list: async (signal) => (await list(signal)).map(({ state, created }) => ({ state, created })),
    open,
  };
};
