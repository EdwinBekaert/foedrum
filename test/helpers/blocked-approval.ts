// What the tests of `foedrum approve --blocked-by` share: what the command reads of GitHub, as the
// real adapters over the fake GitHub API, so a test says nothing of which of them it asks. No
// process starts and nothing reaches the network.

import type { CliContext } from '../../src/cli/run.ts';
import { githubClaimHost } from '../../src/github/claims.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubIssueMarks } from '../../src/github/marks.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { githubTargetTracker } from '../../src/github/tracker.ts';
import { issuesConfig, LOGIN } from './barkeeper-issues.ts';
import { ghOver } from './fake-gh.ts';
import type { FakeApiIssue, FakeGitHubApi } from './fake-github-api.ts';

/**
 * An issue of a repository other than the Brewery that an approval may wait for. Its REST id is
 * its own, apart from the one the fake gives a Brewery issue of the same number.
 */
export const blockerIssue = (number: number, more: Partial<FakeApiIssue> = {}): FakeApiIssue => ({
  number,
  id: 7_000_000_000 + number,
  labels: [],
  author: 'ann',
  title: `Last call ${number}`,
  state: 'open',
  ...more,
});

/** What a command reads of GitHub through `api`, under the Brewery of `issuesConfig`. */
export const githubReadsOf = (api: FakeGitHubApi): Partial<CliContext> => {
  const client = createGitHubClient({ exec: ghOver(api.fetch).exec });
  const reads = createGitHubReads(client);
  return {
    config: () => issuesConfig,
    claims: () => githubClaimHost(client),
    issueMarks: () => githubIssueMarks({ client, reads, login: LOGIN }),
    queue: () => ({ tracker: githubTargetTracker(reads), login: async () => LOGIN }),
  };
};
