// The ci-ok shell with a fake jobs reader: what it reads from the environment the CI job sets, and
// when it asks for the run's job list. The decisions are in ci-ok-core.test.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCiOk } from '../../scripts/ci-ok.ts';

const env = {
  CHECK: 'success',
  PACKAGE: 'success',
  AUDIT: 'success',
  CLA: 'skipped',
  EVENT: 'push',
};

// The jobs endpoint's answer for a run whose macOS check leg was never given a runner.
const macosLost = {
  total_count: 4,
  jobs: [
    { name: 'check (ubuntu-latest)', conclusion: 'success', runner_id: 1 },
    { name: 'check (windows-latest)', conclusion: 'success', runner_id: 2 },
    { name: 'check (macos-latest)', conclusion: 'cancelled', runner_id: null },
    { name: 'ci-ok', conclusion: null, runner_id: 3 },
  ],
};

// A reader that records how often it was asked.
const reader = (answer: unknown) => {
  const calls = { count: 0 };
  const readJobs = async (): Promise<unknown> => {
    calls.count += 1;
    return answer;
  };
  return { calls, readJobs };
};

describe('runCiOk', () => {
  it('passes without asking for the job list when every needed job succeeded', async () => {
    const jobs = reader(macosLost);
    assert.equal((await runCiOk(env, jobs.readJobs)).ok, true);
    assert.equal(jobs.calls.count, 0);
  });

  it('reads the event from the environment: a skipped CLA job fails a pull request', async () => {
    const jobs = reader({ jobs: [] });
    assert.equal((await runCiOk({ ...env, EVENT: 'pull_request' }, jobs.readJobs)).ok, false);
  });

  it('passes a pull request whose CLA job succeeded', async () => {
    const jobs = reader({ jobs: [] });
    assert.equal(
      (await runCiOk({ ...env, EVENT: 'pull_request', CLA: 'success' }, jobs.readJobs)).ok,
      true,
    );
  });

  it('fails a failed audit without asking for the job list', async () => {
    const jobs = reader(macosLost);
    assert.equal((await runCiOk({ ...env, AUDIT: 'failure' }, jobs.readJobs)).ok, false);
    assert.equal(jobs.calls.count, 0);
  });

  it('asks for the job list once when the check result is not success, and passes a lost macOS leg', async () => {
    const jobs = reader(macosLost);
    const verdict = await runCiOk({ ...env, CHECK: 'cancelled' }, jobs.readJobs);
    assert.equal(verdict.ok, true);
    assert.equal(jobs.calls.count, 1);
  });

  it('fails a check result that is not success when the job list shows a macOS leg that failed', async () => {
    const ranAndFailed = {
      jobs: [
        { name: 'check (ubuntu-latest)', conclusion: 'success', runner_id: 1 },
        { name: 'check (macos-latest)', conclusion: 'failure', runner_id: 4 },
      ],
    };
    const jobs = reader(ranAndFailed);
    assert.equal((await runCiOk({ ...env, CHECK: 'failure' }, jobs.readJobs)).ok, false);
  });

  it('fails when the job list cannot be read', async () => {
    const readJobs = async (): Promise<unknown> => {
      throw new Error('HTTP 502');
    };
    assert.equal((await runCiOk({ ...env, CHECK: 'cancelled' }, readJobs)).ok, false);
  });

  it('fails when the job list is not a jobs answer', async () => {
    const jobs = reader({ message: 'Bad credentials' });
    assert.equal((await runCiOk({ ...env, CHECK: 'cancelled' }, jobs.readJobs)).ok, false);
  });

  it('fails without the results and the event in the environment', async () => {
    for (const name of ['CHECK', 'PACKAGE', 'AUDIT', 'CLA', 'EVENT'] as const) {
      const { [name]: _left, ...rest } = env;
      assert.equal((await runCiOk(rest, reader(macosLost).readJobs)).ok, false, name);
      assert.equal(
        (await runCiOk({ ...env, [name]: '' }, reader(macosLost).readJobs)).ok,
        false,
        name,
      );
    }
  });
});
