// The Brewery's rack and learning issues on GitHub (docs/design/engine/drivers.md): those labelled
// recipe:rack and recipe:repitch, open or closed, through the schedules' reads, and the opening of the
// next one with its label. Everything it reads is untrusted input, checked field by field.

import {
  LEARNING_LABEL,
  type LearningIssues,
  RACK_LABEL,
  type RackIssues,
} from '../engine/rack-schedule.ts';
import type { GitHubClient } from './client.ts';
import type { GitHubReads } from './reads.ts';
import { githubScheduleIssues } from './schedule-issues.ts';

/** The Brewery's issues labelled `label`, and the opening of the next; `kind` names it in a refusal. */
const labelledIssues = (
  reads: GitHubReads,
  client: GitHubClient,
  brewery: string,
  label: string,
  kind: string,
) => {
  const issues = githubScheduleIssues(reads, client, brewery, kind);
  return {
    list: async (signal?: AbortSignal) =>
      (await issues.list(label, signal)).map(({ number, state, created }) => ({
        number,
        state,
        created,
      })),
    open: (title: string, body: string, signal?: AbortSignal): Promise<number> =>
      issues.open(label, title, body, signal),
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
