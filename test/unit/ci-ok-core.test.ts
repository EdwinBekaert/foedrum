// The ci-ok decision on plain data: the results of the needed jobs, the event and the run's job
// list. The shell is in ci-ok-shell.test.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ciOk, type NeedResults, parseJobs, type RunJob } from '../../scripts/ci-ok/core.ts';

const passed: NeedResults = {
  check: 'success',
  package: 'success',
  audit: 'success',
  cla: 'skipped',
};

// A job a runner took and that ended as `conclusion`, and one that no runner took.
const ran = (name: string, conclusion: string): RunJob => ({ name, conclusion, runner_id: 7 });
const notAcquired = (name: string): RunJob => ({ name, conclusion: 'cancelled', runner_id: null });

const checkLegs = (macos: RunJob): RunJob[] => [
  ran('check (ubuntu-latest)', 'success'),
  ran('check (windows-latest)', 'success'),
  macos,
];
const packageLegs = (macos: RunJob): RunJob[] => [
  ran('package / package (ubuntu-latest)', 'success'),
  ran('package / package (windows-latest)', 'success'),
  macos,
];
// The other jobs of the run: ci-ok itself is still running when it reads the list.
const others: RunJob[] = [
  ran('npm audit', 'success'),
  { name: 'ci-ok', conclusion: null, runner_id: 9 },
];

const macosCheckLost = notAcquired('check (macos-latest)');
const macosPackageLost = notAcquired('package / package (macos-latest)');
const allRan = [
  ...checkLegs(ran('check (macos-latest)', 'success')),
  ...packageLegs(ran('package / package (macos-latest)', 'success')),
  ...others,
];

describe('ciOk', () => {
  it('passes a push where every needed job succeeded', () => {
    assert.equal(ciOk('push', passed, allRan).ok, true);
  });

  it('passes a pull request where every needed job succeeded and the CLA check passed', () => {
    assert.equal(ciOk('pull_request', { ...passed, cla: 'success' }, []).ok, true);
  });

  it('fails a pull request whose CLA check was skipped', () => {
    assert.equal(ciOk('pull_request', { ...passed, cla: 'skipped' }, []).ok, false);
  });

  it('fails a pull request whose CLA check failed', () => {
    assert.equal(ciOk('pull_request', { ...passed, cla: 'failure' }, []).ok, false);
  });

  it('passes a nightly run whose CLA job was skipped', () => {
    assert.equal(ciOk('schedule', passed, []).ok, true);
  });

  it('fails a failed audit', () => {
    assert.equal(ciOk('push', { ...passed, audit: 'failure' }, allRan).ok, false);
  });

  it('fails a cancelled audit', () => {
    assert.equal(ciOk('push', { ...passed, audit: 'cancelled' }, allRan).ok, false);
  });

  it('passes when only the macOS check leg was never given a runner', () => {
    const jobs = [
      ...checkLegs(macosCheckLost),
      ...packageLegs(ran('package / package (macos-latest)', 'success')),
      ...others,
    ];
    const verdict = ciOk('push', { ...passed, check: 'cancelled' }, jobs);
    assert.equal(verdict.ok, true);
    assert.match(verdict.line, /check \(macos-latest\)/);
  });

  it('passes when only the macOS package leg was never given a runner', () => {
    const jobs = [
      ...checkLegs(ran('check (macos-latest)', 'success')),
      ...packageLegs(macosPackageLost),
      ...others,
    ];
    const verdict = ciOk('push', { ...passed, package: 'cancelled' }, jobs);
    assert.equal(verdict.ok, true);
    assert.match(verdict.line, /package \(macos-latest\)/);
  });

  it('passes when the macOS check and package legs were both never given a runner', () => {
    const jobs = [...checkLegs(macosCheckLost), ...packageLegs(macosPackageLost), ...others];
    const results = { ...passed, check: 'cancelled', package: 'cancelled' };
    assert.equal(ciOk('schedule', results, jobs).ok, true);
  });

  it('fails a macOS check leg that ran and failed a test', () => {
    const jobs = [
      ...checkLegs(ran('check (macos-latest)', 'failure')),
      ...packageLegs(ran('package / package (macos-latest)', 'success')),
      ...others,
    ];
    const verdict = ciOk('push', { ...passed, check: 'failure' }, jobs);
    assert.equal(verdict.ok, false);
    assert.match(verdict.line, /check \(macos-latest\)/);
  });

  it('fails a macOS package leg that ran and failed', () => {
    const jobs = [
      ...checkLegs(ran('check (macos-latest)', 'success')),
      ...packageLegs(ran('package / package (macos-latest)', 'failure')),
      ...others,
    ];
    assert.equal(ciOk('push', { ...passed, package: 'failure' }, jobs).ok, false);
  });

  it('fails a macOS leg that a runner took and that was then cancelled', () => {
    const timedOut: RunJob = {
      name: 'check (macos-latest)',
      conclusion: 'cancelled',
      runner_id: 7,
    };
    const jobs = [
      ...checkLegs(timedOut),
      ...packageLegs(ran('package / package (macos-latest)', 'success')),
      ...others,
    ];
    const verdict = ciOk('push', { ...passed, check: 'cancelled' }, jobs);
    assert.equal(verdict.ok, false);
    assert.match(verdict.line, /check \(macos-latest\)/);
  });

  it('fails a macOS leg that was never given a runner when another check leg failed', () => {
    const jobs = [
      ran('check (ubuntu-latest)', 'success'),
      ran('check (windows-latest)', 'failure'),
      macosCheckLost,
      ...packageLegs(ran('package / package (macos-latest)', 'success')),
      ...others,
    ];
    const verdict = ciOk('push', { ...passed, check: 'failure' }, jobs);
    assert.equal(verdict.ok, false);
    assert.match(verdict.line, /check \(windows-latest\)/);
  });

  it('fails a macOS check leg never given a runner when a package leg failed', () => {
    const jobs = [
      ...checkLegs(macosCheckLost),
      ran('package / package (ubuntu-latest)', 'failure'),
      ran('package / package (windows-latest)', 'success'),
      ran('package / package (macos-latest)', 'success'),
      ...others,
    ];
    const results = { ...passed, check: 'cancelled', package: 'failure' };
    assert.equal(ciOk('push', results, jobs).ok, false);
  });

  it('fails a macOS check leg never given a runner when the audit failed', () => {
    const jobs = [
      ...checkLegs(macosCheckLost),
      ...packageLegs(ran('package / package (macos-latest)', 'success')),
      ...others,
    ];
    const results = { ...passed, check: 'cancelled', audit: 'failure' };
    assert.equal(ciOk('push', results, jobs).ok, false);
  });

  it('fails a Linux or Windows leg that was never given a runner', () => {
    for (const lost of ['check (ubuntu-latest)', 'check (windows-latest)']) {
      const jobs = [
        ...checkLegs(ran('check (macos-latest)', 'success')).filter((job) => job.name !== lost),
        notAcquired(lost),
        ...packageLegs(ran('package / package (macos-latest)', 'success')),
        ...others,
      ];
      const verdict = ciOk('push', { ...passed, check: 'cancelled' }, jobs);
      assert.equal(verdict.ok, false, lost);
      assert.ok(verdict.line.includes(lost), lost);
    }
  });

  it('fails a non-success result that no job of the run explains', () => {
    const jobs = [
      ...checkLegs(ran('check (macos-latest)', 'success')),
      ...packageLegs(ran('package / package (macos-latest)', 'success')),
      ...others,
    ];
    assert.equal(ciOk('push', { ...passed, check: 'cancelled' }, jobs).ok, false);
  });

  it('fails a non-success result when the job list is empty', () => {
    assert.equal(ciOk('push', { ...passed, check: 'cancelled' }, []).ok, false);
    assert.equal(ciOk('push', { ...passed, package: 'cancelled' }, []).ok, false);
  });

  it('explains a check result by the check legs only, not by a lost package leg', () => {
    const jobs = [
      ...checkLegs(ran('check (macos-latest)', 'success')),
      ...packageLegs(macosPackageLost),
      ...others,
    ];
    assert.equal(
      ciOk('push', { ...passed, check: 'cancelled', package: 'cancelled' }, jobs).ok,
      false,
    );
  });
});

describe('parseJobs', () => {
  it('keeps the name, the conclusion and the runner of each job and nothing else', () => {
    const body = {
      total_count: 2,
      jobs: [
        {
          id: 1,
          name: 'check (ubuntu-latest)',
          conclusion: 'success',
          runner_id: 12,
          steps: [{ name: 'Set up job' }],
        },
        {
          id: 2,
          name: 'check (macos-latest)',
          conclusion: 'cancelled',
          runner_id: null,
          runner_name: null,
          steps: [],
        },
      ],
    };
    assert.deepEqual(parseJobs(body), [
      { name: 'check (ubuntu-latest)', conclusion: 'success', runner_id: 12 },
      { name: 'check (macos-latest)', conclusion: 'cancelled', runner_id: null },
    ]);
  });

  it('reads a job still running as one with no conclusion', () => {
    const body = { jobs: [{ name: 'ci-ok', conclusion: null, runner_id: 9 }] };
    assert.deepEqual(parseJobs(body), [{ name: 'ci-ok', conclusion: null, runner_id: 9 }]);
  });

  it('refuses an answer with no jobs list', () => {
    assert.throws(() => parseJobs({ message: 'Not Found' }), /jobs/);
    assert.throws(() => parseJobs(null), /jobs/);
  });
});
