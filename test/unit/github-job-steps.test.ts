// The steps of a GitHub Actions job, which the pass reads to tell a job that failed before the
// repository's test step from one that ran its tests (#1758): from synthetic answers in the shape
// GitHub's REST API gives, through a fake `fetch`; no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PullRequestCheckReader } from '../../src/engine/pr-checks.ts';
import { githubCheckReader } from '../../src/github/checks.ts';
import { createGitHubClient, GitHubRateLimited } from '../../src/github/client.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { type Answer, fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';

const api = 'https://api.github.com';
const pullRequest = 'https://github.com/acme/web/pull/12';

const readerWith = (answers: Answer[]) => {
  const fake = fakeFetch(answers);
  const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
  return { reader: githubCheckReader(createGitHubReads(client), client), requests: fake.requests };
};
const stepsOf = (reader: PullRequestCheckReader, job: number, signal?: AbortSignal) => {
  assert.ok(reader.steps, 'the GitHub reader reads steps');
  return reader.steps(pullRequest, job, signal);
};

/** A job as GitHub answers `GET /repos/{owner}/{repo}/actions/jobs/{job_id}`, with what the reader never keeps. */
const job = (steps: unknown[]) => ({
  id: 9,
  name: 'test',
  status: 'completed',
  conclusion: 'failure',
  html_url: 'https://github.com/acme/web/actions/runs/7/job/9',
  runner_name: 'GitHub Actions 1',
  steps,
});
const step = (number: number, name: string, status: string, conclusion: string | null) => ({
  name,
  status,
  conclusion,
  number,
  started_at: '2026-12-10T10:00:00.000Z',
  completed_at: '2026-12-10T10:00:05.000Z',
});

describe('githubCheckReader: the steps of a job (#1758)', () => {
  it('reads the steps of the job in the repository of the pull request, each with its name and conclusion', async () => {
    const { reader, requests } = readerWith([
      {
        status: 200,
        body: job([
          step(1, 'Set up job', 'completed', 'success'),
          step(2, 'Disable 8dot3 names', 'completed', 'failure'),
          step(3, 'Test', 'completed', 'skipped'),
        ]),
      },
    ]);
    assert.deepStrictEqual(await stepsOf(reader, 9), [
      { name: 'Set up job', conclusion: 'success' },
      { name: 'Disable 8dot3 names', conclusion: 'failure' },
      { name: 'Test', conclusion: 'skipped' },
    ]);
    assert.deepStrictEqual(
      requests.map(({ method, url }) => `${method} ${url}`),
      [`GET ${api}/repos/acme/web/actions/jobs/9`],
    );
  });

  it('names no conclusion for a step that has not ended, and unknown for one it does not know', async () => {
    const { reader } = readerWith([
      {
        status: 200,
        body: job([
          step(1, 'Build', 'in_progress', null),
          step(2, 'Test', 'completed', 'something-new'),
        ]),
      },
    ]);
    assert.deepStrictEqual(await stepsOf(reader, 9), [
      { name: 'Build' },
      { name: 'Test', conclusion: 'unknown' },
    ]);
  });

  for (const status of [403, 404, 410, 500]) {
    it(`gives no steps for a job GitHub answers ${status} to: the pass counts the failure as before`, async () => {
      const { reader } = readerWith([{ status, body: { message: 'no' } }]);
      assert.equal(await stepsOf(reader, 9), undefined);
    });
  }

  it("throws GitHub's rate limit, so the pass reads the steps again after the pause", async () => {
    const { reader } = readerWith([
      { status: 429, body: { message: 'slow down' }, headers: { 'retry-after': '30' } },
    ]);
    await assert.rejects(stepsOf(reader, 9), GitHubRateLimited);
  });

  it('refuses an answer that is not a job with steps', async () => {
    const { reader } = readerWith([{ status: 200, body: { id: 9, steps: 'none' } }]);
    await assert.rejects(stepsOf(reader, 9), /not what it should be/);
  });

  it('refuses a job id that is no whole number above zero, and asks GitHub nothing', async () => {
    const { reader, requests } = readerWith([]);
    for (const bad of [0, -1, 1.5, 2 ** 53]) {
      await assert.rejects(stepsOf(reader, bad), new RegExp(`${bad} is no job id`));
    }
    assert.deepStrictEqual(requests, []);
  });
});
