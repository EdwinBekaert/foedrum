// An issue GitHub lists without a title (#1893): the schedule reads it with an empty title, so no
// entry counts it as its own, over the fake GitHub API through a fake `gh`; no network and no process.

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createGitHubClient } from '../../src/github/client.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { githubScheduleIssues } from '../../src/github/schedule-issues.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';

it('reads an issue listed without a title with an empty one', async () => {
  const listed = {
    number: 3,
    state: 'open',
    user: { login: 'ann' },
    labels: [{ name: 'recipe:stocktake' }],
    created_at: '2026-09-01T00:00:00.000Z',
    issue_dependencies_summary: { blocked_by: 0 },
  };
  const github = fakeGitHubApi({
    login: 'ann',
    issues: { 'acme/brewery': [] },
    instead: (method) => (method === 'GET' ? { status: 200, body: [listed] } : undefined),
  });
  const client = createGitHubClient({ exec: ghOver(github.fetch).exec });
  const schedule = githubScheduleIssues(createGitHubReads(client), client, 'acme/brewery');
  assert.deepEqual(await schedule.list('recipe:stocktake'), [
    { number: 3, title: '', state: 'open', created: '2026-09-01T00:00:00.000Z' },
  ]);
});
