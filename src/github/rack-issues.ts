// The Brewery's rack and learning issues on GitHub (docs/design/engine/drivers.md): those labelled
// recipe:rack and recipe:repitch, open or closed, through the schedules' reads, and the opening of the
// next rack issue with its label. Everything it reads is untrusted input, checked field by field.

import {
  LEARNING_LABEL,
  type LearningIssues,
  RACK_LABEL,
  type RackIssues,
} from '../engine/rack-schedule.ts';
import type { GitHubClient } from './client.ts';
import type { GitHubReads } from './reads.ts';
import { githubScheduleIssues } from './schedule-issues.ts';

/** The Brewery's learning issues on GitHub: those labelled recipe:repitch. */
export const githubLearningIssues = (
  reads: GitHubReads,
  client: GitHubClient,
  brewery: string,
): LearningIssues => {
  const issues = githubScheduleIssues(reads, client, brewery, 'learning');
  return {
    list: async (signal) =>
      (await issues.list(LEARNING_LABEL, signal)).map(({ number, state, created }) => ({
        number,
        state,
        created,
      })),
  };
};

export const githubRackIssues = (
  reads: GitHubReads,
  client: GitHubClient,
  brewery: string,
): RackIssues => {
  const issues = githubScheduleIssues(reads, client, brewery, 'rack');
  return {
    list: async (signal) =>
      (await issues.list(RACK_LABEL, signal)).map(({ state, created }) => ({ state, created })),
    open: (title, body, signal) => issues.open(RACK_LABEL, title, body, signal),
  };
};
