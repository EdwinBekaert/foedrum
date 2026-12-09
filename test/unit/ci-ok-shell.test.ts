// The ci-ok shell with fake readers: what it reads from the environment the CI job sets, and when it
// asks for the run's job list and for the annotations of a job. The decisions are in
// ci-ok-core.test.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runCiOk } from '../../scripts/ci-ok.ts';
import {
  apiJobNoRunner,
  apiJobRan,
  canceledByHandAnnotations,
  jobsAnswer,
  notAcquiredAnnotations,
  timedOutAnnotations,
} from '../helpers/ci-run.ts';

const env = {
  CHECK: 'success',
  PACKAGE: 'success',
  AUDIT: 'success',
  CLA: 'skipped',
  EVENT: 'push',
};

const CHECK_MACOS = 13;
const PACKAGE_MACOS = 16;

// The jobs endpoint's answer for a run whose macOS check leg was never given a runner.
const macosLost = jobsAnswer(
  apiJobRan(11, 'check (ubuntu-latest)', 'success'),
  apiJobRan(12, 'check (windows-latest)', 'success'),
  apiJobNoRunner(CHECK_MACOS, 'check (macos-latest)'),
  apiJobRan(14, 'ci-ok', null),
);

// A reader that records how often it was asked.
const reader = (answer: unknown) => {
  const calls = { count: 0 };
  const readJobs = async (): Promise<unknown> => {
    calls.count += 1;
    return answer;
  };
  return { calls, readJobs };
};

// A reader of annotations that answers from a table by job id, records the ids it was asked for, and
// refuses an id the table does not hold, as the host refuses a job that is not there.
const annotationsReader = (table: Record<number, unknown>) => {
  const asked: number[] = [];
  const readAnnotations = async (jobId: number): Promise<unknown> => {
    asked.push(jobId);
    if (!(jobId in table)) throw new Error(`HTTP 404 for job ${jobId}`);
    return table[jobId];
  };
  return { asked, readAnnotations };
};

const noAnnotations = () => annotationsReader({});

describe('runCiOk', () => {
  it('passes without asking for the job list when every needed job succeeded', async () => {
    const jobs = reader(macosLost);
    const annotations = noAnnotations();
    const verdict = await runCiOk(env, jobs.readJobs, annotations.readAnnotations);
    assert.equal(verdict.ok, true);
    assert.equal(jobs.calls.count, 0);
    assert.deepEqual(annotations.asked, []);
  });

  it('reads the event from the environment: a skipped CLA job fails a pull request', async () => {
    const jobs = reader({ jobs: [] });
    const verdict = await runCiOk(
      { ...env, EVENT: 'pull_request' },
      jobs.readJobs,
      noAnnotations().readAnnotations,
    );
    assert.equal(verdict.ok, false);
  });

  it('passes a pull request whose CLA job succeeded', async () => {
    const jobs = reader({ jobs: [] });
    const verdict = await runCiOk(
      { ...env, EVENT: 'pull_request', CLA: 'success' },
      jobs.readJobs,
      noAnnotations().readAnnotations,
    );
    assert.equal(verdict.ok, true);
  });

  it('fails a failed audit without asking for the job list', async () => {
    const jobs = reader(macosLost);
    const annotations = noAnnotations();
    const verdict = await runCiOk(
      { ...env, AUDIT: 'failure' },
      jobs.readJobs,
      annotations.readAnnotations,
    );
    assert.equal(verdict.ok, false);
    assert.equal(jobs.calls.count, 0);
    assert.deepEqual(annotations.asked, []);
  });

  it('asks for the job list once when the check result is not success, and passes a lost macOS leg', async () => {
    const jobs = reader(macosLost);
    const annotations = annotationsReader({ [CHECK_MACOS]: notAcquiredAnnotations() });
    const verdict = await runCiOk(
      { ...env, CHECK: 'cancelled' },
      jobs.readJobs,
      annotations.readAnnotations,
    );
    assert.equal(verdict.ok, true);
    assert.equal(jobs.calls.count, 1);
    assert.match(verdict.line, /^::warning::.*check \(macos-latest\)/m);
  });

  it('asks for the annotations of each cancelled macOS leg and of no other job', async () => {
    const answer = jobsAnswer(
      apiJobRan(11, 'check (ubuntu-latest)', 'success'),
      apiJobNoRunner(12, 'check (windows-latest)'),
      apiJobNoRunner(CHECK_MACOS, 'check (macos-latest)'),
      apiJobRan(15, 'package / package (ubuntu-latest)', 'success'),
      apiJobNoRunner(PACKAGE_MACOS, 'package / package (macos-latest)'),
      apiJobRan(17, 'check (macos-14)', 'success'),
      apiJobRan(18, 'check (macos-15)', 'failure'),
      apiJobRan(19, 'ci-ok', null),
    );
    const annotations = annotationsReader({
      [CHECK_MACOS]: notAcquiredAnnotations(),
      [PACKAGE_MACOS]: notAcquiredAnnotations(),
    });
    await runCiOk(
      { ...env, CHECK: 'cancelled', PACKAGE: 'cancelled' },
      reader(answer).readJobs,
      annotations.readAnnotations,
    );
    assert.deepEqual([...annotations.asked].sort(), [CHECK_MACOS, PACKAGE_MACOS]);
  });

  it('passes when the macOS check and package legs each have a not-acquired annotation', async () => {
    const answer = jobsAnswer(
      apiJobRan(11, 'check (ubuntu-latest)', 'success'),
      apiJobNoRunner(CHECK_MACOS, 'check (macos-latest)'),
      apiJobRan(15, 'package / package (ubuntu-latest)', 'success'),
      apiJobNoRunner(PACKAGE_MACOS, 'package / package (macos-latest)'),
      apiJobRan(19, 'ci-ok', null),
    );
    const annotations = annotationsReader({
      [CHECK_MACOS]: notAcquiredAnnotations(),
      [PACKAGE_MACOS]: notAcquiredAnnotations(),
    });
    const verdict = await runCiOk(
      { ...env, CHECK: 'cancelled', PACKAGE: 'cancelled' },
      reader(answer).readJobs,
      annotations.readAnnotations,
    );
    assert.equal(verdict.ok, true);
  });

  it('judges each macOS leg on its own annotations: one cancelled by hand fails beside one not acquired', async () => {
    const answer = jobsAnswer(
      apiJobRan(11, 'check (ubuntu-latest)', 'success'),
      apiJobNoRunner(CHECK_MACOS, 'check (macos-latest)'),
      apiJobRan(15, 'package / package (ubuntu-latest)', 'success'),
      apiJobNoRunner(PACKAGE_MACOS, 'package / package (macos-latest)'),
      apiJobRan(19, 'ci-ok', null),
    );
    const annotations = annotationsReader({
      [CHECK_MACOS]: notAcquiredAnnotations(),
      [PACKAGE_MACOS]: canceledByHandAnnotations(),
    });
    const verdict = await runCiOk(
      { ...env, CHECK: 'cancelled', PACKAGE: 'cancelled' },
      reader(answer).readJobs,
      annotations.readAnnotations,
    );
    assert.equal(verdict.ok, false);
    assert.match(verdict.line, /package \/ package \(macos-latest\)/);
    assert.match(verdict.line, /^::warning::.*check \(macos-latest\)/m);
  });

  it('fails a macOS leg cancelled by hand while it waited for a runner', async () => {
    const annotations = annotationsReader({ [CHECK_MACOS]: canceledByHandAnnotations() });
    const verdict = await runCiOk(
      { ...env, CHECK: 'cancelled' },
      reader(macosLost).readJobs,
      annotations.readAnnotations,
    );
    assert.equal(verdict.ok, false);
    assert.match(verdict.line, /check \(macos-latest\)/);
    assert.doesNotMatch(verdict.line, /::warning::/);
  });

  it('fails a macOS leg that a runner took and that ran into its timeout', async () => {
    const answer = jobsAnswer(
      apiJobRan(11, 'check (ubuntu-latest)', 'success'),
      apiJobRan(CHECK_MACOS, 'check (macos-latest)', 'cancelled'),
      apiJobRan(14, 'ci-ok', null),
    );
    const annotations = annotationsReader({ [CHECK_MACOS]: timedOutAnnotations() });
    const verdict = await runCiOk(
      { ...env, CHECK: 'cancelled' },
      reader(answer).readJobs,
      annotations.readAnnotations,
    );
    assert.equal(verdict.ok, false);
    assert.match(verdict.line, /check \(macos-latest\)/);
  });

  it('fails a check result that is not success when the job list shows a macOS leg that failed', async () => {
    const ranAndFailed = jobsAnswer(
      apiJobRan(11, 'check (ubuntu-latest)', 'success'),
      apiJobRan(CHECK_MACOS, 'check (macos-latest)', 'failure'),
    );
    const annotations = noAnnotations();
    const verdict = await runCiOk(
      { ...env, CHECK: 'failure' },
      reader(ranAndFailed).readJobs,
      annotations.readAnnotations,
    );
    assert.equal(verdict.ok, false);
    assert.match(verdict.line, /check \(macos-latest\)/);
    assert.deepEqual(annotations.asked, []);
  });

  it('fails when the annotations of a macOS leg cannot be read', async () => {
    const verdict = await runCiOk(
      { ...env, CHECK: 'cancelled' },
      reader(macosLost).readJobs,
      noAnnotations().readAnnotations,
    );
    assert.equal(verdict.ok, false);
    assert.match(verdict.line, /annotations/);
    assert.match(verdict.line, /check \(macos-latest\)/);
  });

  it('fails when the annotations answer is not a list', async () => {
    const annotations = annotationsReader({ [CHECK_MACOS]: { message: 'Bad credentials' } });
    const verdict = await runCiOk(
      { ...env, CHECK: 'cancelled' },
      reader(macosLost).readJobs,
      annotations.readAnnotations,
    );
    assert.equal(verdict.ok, false);
    assert.match(verdict.line, /annotations/);
  });

  it('fails when the job list cannot be read', async () => {
    const readJobs = async (): Promise<unknown> => {
      throw new Error('HTTP 502');
    };
    const verdict = await runCiOk(
      { ...env, CHECK: 'cancelled' },
      readJobs,
      noAnnotations().readAnnotations,
    );
    assert.equal(verdict.ok, false);
  });

  it('fails when the job list is not a jobs answer', async () => {
    const jobs = reader({ message: 'Bad credentials' });
    const verdict = await runCiOk(
      { ...env, CHECK: 'cancelled' },
      jobs.readJobs,
      noAnnotations().readAnnotations,
    );
    assert.equal(verdict.ok, false);
  });

  it('fails without the results and the event in the environment', async () => {
    for (const name of ['CHECK', 'PACKAGE', 'AUDIT', 'CLA', 'EVENT'] as const) {
      const { [name]: _left, ...rest } = env;
      const readAnnotations = noAnnotations().readAnnotations;
      assert.equal(
        (await runCiOk(rest, reader(macosLost).readJobs, readAnnotations)).ok,
        false,
        name,
      );
      assert.equal(
        (await runCiOk({ ...env, [name]: '' }, reader(macosLost).readJobs, readAnnotations)).ok,
        false,
        name,
      );
    }
  });
});
