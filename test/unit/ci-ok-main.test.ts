// The ci-ok script's wiring: the requests for the run's jobs and for the annotations of a job, and the
// command that runs only when the file is the script run. The decisions are in ci-ok-core.test.ts,
// the shell in ci-ok-shell.test.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { exitCodeWhenMain, type Fetch, fetchAnnotations, fetchJobs } from '../../scripts/ci-ok.ts';
import {
  apiJobNoRunner,
  apiJobRan,
  jobsAnswer,
  notAcquiredAnnotations,
} from '../helpers/ci-run.ts';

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

const JOBS_URL = 'https://api.example.test/repos/owner/repo/actions/runs/42/jobs?per_page=100';
const annotationsUrl = (id: number) =>
  `https://api.example.test/repos/owner/repo/check-runs/${id}/annotations?per_page=100`;
const headers = { Authorization: `Bearer ${credential}`, Accept: 'application/vnd.github+json' };

const macosLost = jobsAnswer(
  apiJobRan(21, 'check (ubuntu-latest)', 'success'),
  apiJobNoRunner(23, 'check (macos-latest)'),
);
const windowsLost = jobsAnswer(
  apiJobRan(21, 'check (ubuntu-latest)', 'success'),
  apiJobNoRunner(22, 'check (windows-latest)'),
);

// A fetch that records its requests and answers each from a table by url: a status and a body.
const fake = (answers: Record<string, { status: number; body: unknown }>) => {
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const fetchFn: Fetch = async (url, init) => {
    requests.push({ url, headers: init.headers });
    const answer = answers[url] ?? { status: 404, body: {} };
    return { ok: answer.status === 200, status: answer.status, json: async () => answer.body };
  };
  return { requests, fetchFn };
};

describe('fetchJobs', () => {
  it('asks the jobs endpoint of the run, with the job token, and returns its answer', async () => {
    const api = fake({ [JOBS_URL]: { status: 200, body: macosLost } });
    assert.deepEqual(await fetchJobs(env, api.fetchFn)(), macosLost);
    assert.deepEqual(api.requests, [{ url: JOBS_URL, headers }]);
  });

  it('throws with the status when the endpoint refuses', async () => {
    const api = fake({ [JOBS_URL]: { status: 502, body: {} } });
    await assert.rejects(fetchJobs(env, api.fetchFn)(), /HTTP 502/);
  });
});

describe('fetchAnnotations', () => {
  it('asks the annotations endpoint of the job as a check run, with the job token, and returns its answer', async () => {
    const answer = notAcquiredAnnotations();
    const api = fake({ [annotationsUrl(23)]: { status: 200, body: answer } });
    assert.deepEqual(await fetchAnnotations(env, api.fetchFn)(23), answer);
    assert.deepEqual(api.requests, [{ url: annotationsUrl(23), headers }]);
  });

  it('throws with the status when the endpoint refuses', async () => {
    const api = fake({ [annotationsUrl(23)]: { status: 403, body: {} } });
    await assert.rejects(fetchAnnotations(env, api.fetchFn)(23), /HTTP 403/);
  });
});

describe('exitCodeWhenMain', () => {
  it('does nothing when the file is imported', async () => {
    const api = fake({ [JOBS_URL]: { status: 200, body: macosLost } });
    const lines: string[] = [];
    assert.equal(
      await exitCodeWhenMain(false, env, api.fetchFn, (line) => lines.push(line)),
      undefined,
    );
    assert.deepEqual(api.requests, []);
    assert.deepEqual(lines, []);
  });

  it('exits 0 and warns of the lost macOS leg when its annotations say no runner was acquired', async () => {
    const api = fake({
      [JOBS_URL]: { status: 200, body: macosLost },
      [annotationsUrl(23)]: { status: 200, body: notAcquiredAnnotations() },
    });
    const lines: string[] = [];
    assert.equal(await exitCodeWhenMain(true, env, api.fetchFn, (line) => lines.push(line)), 0);
    assert.deepEqual(
      api.requests.map((request) => request.url),
      [JOBS_URL, annotationsUrl(23)],
    );
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /^::warning::.*macos-latest/m);
  });

  it('exits 1 when the annotations of the lost macOS leg cannot be read', async () => {
    const api = fake({
      [JOBS_URL]: { status: 200, body: macosLost },
      [annotationsUrl(23)]: { status: 403, body: {} },
    });
    const lines: string[] = [];
    assert.equal(await exitCodeWhenMain(true, env, api.fetchFn, (line) => lines.push(line)), 1);
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /annotations/);
  });

  it('exits 1 when a Linux or Windows leg was lost, and asks for no annotations', async () => {
    const api = fake({ [JOBS_URL]: { status: 200, body: windowsLost } });
    const lines: string[] = [];
    assert.equal(await exitCodeWhenMain(true, env, api.fetchFn, (line) => lines.push(line)), 1);
    assert.deepEqual(
      api.requests.map((request) => request.url),
      [JOBS_URL],
    );
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /windows-latest/);
  });
});
