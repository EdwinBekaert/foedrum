// The Brewery's issues a schedule opens and reads on GitHub: those labelled recipe:<recipe>, open or
// closed, and the opening of the next one with its label.

import type { ScheduleIssues } from '../engine/schedules.ts';
import type { GitHubClient } from './client.ts';
import type { GitHubReads } from './reads.ts';

export const githubScheduleIssues = (
  _reads: GitHubReads,
  _client: GitHubClient,
  _brewery: string,
): ScheduleIssues => {
  throw new Error('not implemented');
};
