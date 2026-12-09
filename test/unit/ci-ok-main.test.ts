// The ci-ok script's wiring: the request for the run's jobs and the command that runs only when the
// file is the script run. The decisions are in ci-ok-core.test.ts, the shell in ci-ok-shell.test.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { exitCodeWhenMain, type Fetch, fetchJobs } from '../../scripts/ci-ok.ts';

// Built at run time, so that no literal looks like a credential.
const credential = ['job', 'credential'].join('-');
const env = {
  GITHUB_API_URL: 'https://api.example.test',
  GITHUB_REPOSITORY: 'owner/repo',
  GITHUB_RUN_ID: '42',
  [['GH', 'TOKEN'].join('_')]: credential,
  CHECK: 'cancelled',
  PACKAGE: 'success',
  AUDIT: 'success',
  CLA: 'skipped',
  EVENT: 'push',
};

const macosLost = {
  jobs: [
    { name: 'check (ubuntu-latest)', conclusion: 'success', runner_id: 1 },
    { name: 'check (macos-latest)', conclusion: 'cancelled', runner_id: null },
  ],
};
const windowsLost = {
  jobs: [
    { name: 'check (ubuntu-latest)', conclusion: 'success', runner_id: 1 },
    { name: 'check (windows-latest)', conclusion: 'cancelled', runner_id: null },
  ],
};

// A fetch that records its requests and answers each with the same response.
const fake = (status: number, body: unknown) => {
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const fetchFn: Fetch = async (url, init) => {
    requests.push({ url, headers: init.headers });
    return { ok: status === 200, status, json: async () => body };
  };
  return { requests, fetchFn };
};

describe('fetchJobs', () => {
  it('asks the jobs endpoint of the run, with the job token, and returns its answer', async () => {
    const api = fake(200, macosLost);
    assert.deepEqual(await fetchJobs(env, api.fetchFn)(), macosLost);
    assert.deepEqual(api.requests, [
      {
        url: 'https://api.example.test/repos/owner/repo/actions/runs/42/jobs?per_page=100',
        headers: {
          Authorization: `Bearer ${credential}`,
          Accept: 'application/vnd.github+json',
        },
      },
    ]);
  });

  it('throws with the status when the endpoint refuses', async () => {
    const api = fake(502, {});
    await assert.rejects(fetchJobs(env, api.fetchFn)(), /HTTP 502/);
  });
});

describe('exitCodeWhenMain', () => {
  it('does nothing when the file is imported', async () => {
    const api = fake(200, macosLost);
    const lines: string[] = [];
    assert.equal(
      await exitCodeWhenMain(false, env, api.fetchFn, (line) => lines.push(line)),
      undefined,
    );
    assert.deepEqual(api.requests, []);
    assert.deepEqual(lines, []);
  });

  it('exits 0 and says the lost macOS leg when it is the script run', async () => {
    const api = fake(200, macosLost);
    const lines: string[] = [];
    assert.equal(await exitCodeWhenMain(true, env, api.fetchFn, (line) => lines.push(line)), 0);
    assert.equal(api.requests.length, 1);
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /macos-latest/);
  });

  it('exits 1 when a Linux or Windows leg was lost', async () => {
    const api = fake(200, windowsLost);
    const lines: string[] = [];
    assert.equal(await exitCodeWhenMain(true, env, api.fetchFn, (line) => lines.push(line)), 1);
    assert.equal(lines.length, 1);
  });
});
