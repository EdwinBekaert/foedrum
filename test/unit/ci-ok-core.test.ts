// The ci-ok decision on plain data: the results of the needed jobs, the event, the run's job list and
// the ids of the jobs whose annotations say that no runner was acquired. The shell is in
// ci-ok-shell.test.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ciOk, isNotAcquired, type NeedResults, parseJobs } from '../../scripts/ci-ok/core.ts';
import {
  apiJobNoRunner,
  apiJobRan,
  canceledByHandAnnotations,
  jobsAnswer,
  NOT_ACQUIRED_MESSAGE,
  notAcquiredAnnotations,
  runJob,
  timedOutAnnotations,
} from '../helpers/ci-run.ts';

const passed: NeedResults = {
  check: 'success',
  package: 'success',
  audit: 'success',
  cla: 'skipped',
};

const CHECK_MACOS = 3;
const PACKAGE_MACOS = 6;
const macosCheck = (conclusion: string) => runJob(CHECK_MACOS, 'check (macos-latest)', conclusion);
const macosPackage = (conclusion: string) =>
  runJob(PACKAGE_MACOS, 'package / package (macos-latest)', conclusion);

const checkLegs = (macos: ReturnType<typeof runJob>) => [
  runJob(1, 'check (ubuntu-latest)', 'success'),
  runJob(2, 'check (windows-latest)', 'success'),
  macos,
];
const packageLegs = (macos: ReturnType<typeof runJob>) => [
  runJob(4, 'package / package (ubuntu-latest)', 'success'),
  runJob(5, 'package / package (windows-latest)', 'success'),
  macos,
];
// The other jobs of the run: ci-ok itself is still running when it reads the list.
const others = [runJob(7, 'npm audit', 'success'), runJob(8, 'ci-ok', null)];

const allRan = [
  ...checkLegs(macosCheck('success')),
  ...packageLegs(macosPackage('success')),
  ...others,
];
const none = new Set<number>();

describe('ciOk', () => {
  it('passes a push where every needed job succeeded', () => {
    assert.equal(ciOk('push', passed, allRan, none).ok, true);
  });

  it('passes a pull request where every needed job succeeded and the CLA check passed', () => {
    assert.equal(ciOk('pull_request', { ...passed, cla: 'success' }, [], none).ok, true);
  });

  it('fails a pull request whose CLA check was skipped', () => {
    assert.equal(ciOk('pull_request', { ...passed, cla: 'skipped' }, [], none).ok, false);
  });

  it('fails a pull request whose CLA check failed', () => {
    assert.equal(ciOk('pull_request', { ...passed, cla: 'failure' }, [], none).ok, false);
  });

  it('passes a nightly run whose CLA job was skipped', () => {
    assert.equal(ciOk('schedule', passed, [], none).ok, true);
  });

  it('fails a failed audit', () => {
    assert.equal(ciOk('push', { ...passed, audit: 'failure' }, allRan, none).ok, false);
  });

  it('fails a cancelled audit', () => {
    assert.equal(ciOk('push', { ...passed, audit: 'cancelled' }, allRan, none).ok, false);
  });

  it('passes when only the macOS check leg was never given a runner', () => {
    const jobs = [
      ...checkLegs(macosCheck('cancelled')),
      ...packageLegs(macosPackage('success')),
      ...others,
    ];
    const verdict = ciOk('push', { ...passed, check: 'cancelled' }, jobs, new Set([CHECK_MACOS]));
    assert.equal(verdict.ok, true);
    assert.match(verdict.line, /check \(macos-latest\)/);
  });

  it('passes when only the macOS package leg was never given a runner', () => {
    const jobs = [
      ...checkLegs(macosCheck('success')),
      ...packageLegs(macosPackage('cancelled')),
      ...others,
    ];
    const results = { ...passed, package: 'cancelled' };
    const verdict = ciOk('push', results, jobs, new Set([PACKAGE_MACOS]));
    assert.equal(verdict.ok, true);
    assert.match(verdict.line, /package \(macos-latest\)/);
  });

  it('passes when the macOS check and package legs were both never given a runner', () => {
    const jobs = [
      ...checkLegs(macosCheck('cancelled')),
      ...packageLegs(macosPackage('cancelled')),
      ...others,
    ];
    const results = { ...passed, check: 'cancelled', package: 'cancelled' };
    const verdict = ciOk('schedule', results, jobs, new Set([CHECK_MACOS, PACKAGE_MACOS]));
    assert.equal(verdict.ok, true);
  });

  it('prints a warning line for each macOS leg it lets through, so the run summary shows it', () => {
    const jobs = [
      ...checkLegs(macosCheck('cancelled')),
      ...packageLegs(macosPackage('cancelled')),
      ...others,
    ];
    const results = { ...passed, check: 'cancelled', package: 'cancelled' };
    const { line } = ciOk('push', results, jobs, new Set([CHECK_MACOS, PACKAGE_MACOS]));
    assert.match(line, /^::warning::.*check \(macos-latest\)/m);
    assert.match(line, /^::warning::.*package \(macos-latest\)/m);
  });

  it('prints no warning line for a run where every job succeeded', () => {
    const { line } = ciOk('push', passed, allRan, none);
    assert.match(line, /^check: success$/m);
    assert.doesNotMatch(line, /::warning::/);
  });

  it('fails a macOS leg that was cancelled and that the annotations do not show as never given a runner', () => {
    const jobs = [
      ...checkLegs(macosCheck('cancelled')),
      ...packageLegs(macosPackage('success')),
      ...others,
    ];
    const verdict = ciOk('push', { ...passed, check: 'cancelled' }, jobs, none);
    assert.equal(verdict.ok, false);
    assert.match(verdict.line, /check \(macos-latest\)/);
    assert.doesNotMatch(verdict.line, /::warning::/);
  });

  it('lets a macOS leg through only on its own annotations, not on those of another leg', () => {
    const jobs = [
      ...checkLegs(macosCheck('cancelled')),
      ...packageLegs(macosPackage('cancelled')),
      ...others,
    ];
    const results = { ...passed, check: 'cancelled', package: 'cancelled' };
    const verdict = ciOk('push', results, jobs, new Set([PACKAGE_MACOS]));
    assert.equal(verdict.ok, false);
    assert.match(verdict.line, /^::warning::.*package \(macos-latest\)/m);
    assert.doesNotMatch(verdict.line, /^::warning::.*check \(macos-latest\)/m);
  });

  it('fails a macOS leg that ran and failed a test', () => {
    const jobs = [
      ...checkLegs(macosCheck('failure')),
      ...packageLegs(macosPackage('success')),
      ...others,
    ];
    const verdict = ciOk('push', { ...passed, check: 'failure' }, jobs, none);
    assert.equal(verdict.ok, false);
    assert.match(verdict.line, /check \(macos-latest\)/);
  });

  it('fails a macOS package leg that ran and failed', () => {
    const jobs = [
      ...checkLegs(macosCheck('success')),
      ...packageLegs(macosPackage('failure')),
      ...others,
    ];
    assert.equal(ciOk('push', { ...passed, package: 'failure' }, jobs, none).ok, false);
  });

  it('fails a macOS leg that failed even when the annotations say no runner was acquired', () => {
    const jobs = [
      ...checkLegs(macosCheck('failure')),
      ...packageLegs(macosPackage('success')),
      ...others,
    ];
    const verdict = ciOk('push', { ...passed, check: 'failure' }, jobs, new Set([CHECK_MACOS]));
    assert.equal(verdict.ok, false);
    assert.match(verdict.line, /check \(macos-latest\)/);
  });

  it('fails a macOS leg that was never given a runner when another check leg failed', () => {
    const jobs = [
      runJob(1, 'check (ubuntu-latest)', 'success'),
      runJob(2, 'check (windows-latest)', 'failure'),
      macosCheck('cancelled'),
      ...packageLegs(macosPackage('success')),
      ...others,
    ];
    const verdict = ciOk('push', { ...passed, check: 'failure' }, jobs, new Set([CHECK_MACOS]));
    assert.equal(verdict.ok, false);
    assert.match(verdict.line, /check \(windows-latest\)/);
  });

  it('fails a macOS check leg never given a runner when a package leg failed', () => {
    const jobs = [
      ...checkLegs(macosCheck('cancelled')),
      runJob(4, 'package / package (ubuntu-latest)', 'failure'),
      runJob(5, 'package / package (windows-latest)', 'success'),
      macosPackage('success'),
      ...others,
    ];
    const results = { ...passed, check: 'cancelled', package: 'failure' };
    const verdict = ciOk('push', results, jobs, new Set([CHECK_MACOS]));
    assert.equal(verdict.ok, false);
    assert.match(verdict.line, /package \(ubuntu-latest\)/);
  });

  it('fails a macOS check leg never given a runner when the audit failed', () => {
    const jobs = [
      ...checkLegs(macosCheck('cancelled')),
      ...packageLegs(macosPackage('success')),
      ...others,
    ];
    const results = { ...passed, check: 'cancelled', audit: 'failure' };
    const verdict = ciOk('push', results, jobs, new Set([CHECK_MACOS]));
    assert.equal(verdict.ok, false);
    assert.match(verdict.line, /audit: failure/);
  });

  it('fails a Linux or Windows leg that was never given a runner', () => {
    for (const [id, lost] of [
      [1, 'check (ubuntu-latest)'],
      [2, 'check (windows-latest)'],
    ] as const) {
      const jobs = [
        ...checkLegs(macosCheck('success')).filter((job) => job.id !== id),
        runJob(id, lost, 'cancelled'),
        ...packageLegs(macosPackage('success')),
        ...others,
      ];
      const verdict = ciOk('push', { ...passed, check: 'cancelled' }, jobs, new Set([id]));
      assert.equal(verdict.ok, false, lost);
      assert.ok(verdict.line.includes(lost), lost);
    }
  });

  it('fails a non-success result that no job of the run explains', () => {
    assert.equal(ciOk('push', { ...passed, check: 'cancelled' }, allRan, none).ok, false);
  });

  it('fails a non-success result when the job list is empty', () => {
    assert.equal(ciOk('push', { ...passed, check: 'cancelled' }, [], none).ok, false);
    assert.equal(ciOk('push', { ...passed, package: 'cancelled' }, [], none).ok, false);
  });

  it('explains a check result by the check legs only, not by a lost package leg', () => {
    const jobs = [
      ...checkLegs(macosCheck('success')),
      ...packageLegs(macosPackage('cancelled')),
      ...others,
    ];
    const results = { ...passed, check: 'cancelled', package: 'cancelled' };
    assert.equal(ciOk('push', results, jobs, new Set([PACKAGE_MACOS])).ok, false);
  });
});

describe('parseJobs', () => {
  it('keeps the id, the name and the conclusion of each job and nothing else', () => {
    const body = jobsAnswer(
      apiJobRan(101, 'check (ubuntu-latest)', 'success'),
      apiJobNoRunner(102, 'check (macos-latest)'),
    );
    assert.deepEqual(parseJobs(body), [
      { id: 101, name: 'check (ubuntu-latest)', conclusion: 'success' },
      { id: 102, name: 'check (macos-latest)', conclusion: 'cancelled' },
    ]);
  });

  it('reads a job still running as one with no conclusion', () => {
    const body = jobsAnswer(apiJobRan(9, 'ci-ok', null));
    assert.deepEqual(parseJobs(body), [{ id: 9, name: 'ci-ok', conclusion: null }]);
  });

  it('refuses an answer with no jobs list', () => {
    assert.throws(() => parseJobs({ message: 'Not Found' }), /jobs/);
    assert.throws(() => parseJobs(null), /jobs/);
  });
});

describe('isNotAcquired', () => {
  it('says yes when an annotation says the job was not acquired by a runner', () => {
    assert.equal(isNotAcquired(notAcquiredAnnotations()), true);
  });

  it('says no for a job cancelled by hand while it waited', () => {
    assert.equal(isNotAcquired(canceledByHandAnnotations()), false);
  });

  it('says no for a job a runner took and that ran into its timeout', () => {
    assert.equal(isNotAcquired(timedOutAnnotations()), false);
  });

  it('says no for a job with no annotation', () => {
    assert.equal(isNotAcquired([]), false);
  });

  it('says no when the message only quotes the sentence, as a step of a job that ran can', () => {
    const quoted = [{ message: `Step output: ${NOT_ACQUIRED_MESSAGE}` }];
    assert.equal(isNotAcquired(quoted), false);
    assert.equal(isNotAcquired([{ message: NOT_ACQUIRED_MESSAGE }]), true);
  });

  it('skips an entry that has no text message and still finds the sentence in another', () => {
    const entries = [{ message: null }, {}, 'text', { message: NOT_ACQUIRED_MESSAGE }];
    assert.equal(isNotAcquired(entries), true);
    assert.equal(isNotAcquired(entries.slice(0, 3)), false);
  });

  it('refuses an answer that is not a list', () => {
    assert.throws(() => isNotAcquired({ message: 'Not Found' }), /annotations/);
    assert.throws(() => isNotAcquired(null), /annotations/);
    assert.equal(isNotAcquired([]), false);
  });
});
