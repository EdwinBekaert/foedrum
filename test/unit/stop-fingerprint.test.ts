import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { stopFingerprint } from '../../src/engine/stop-fingerprint.ts';
import type { StuckReason } from '../../src/schemas/events.ts';

const sha = 'a'.repeat(40);
const pullRequest = 'https://github.com/acme/api/pull/7';
const at = '2026-10-15T12:00:00.000Z';

type Blocked = Extract<StuckReason, { kind: 'blocked' }>;
type PullRequestFailed = Extract<StuckReason, { kind: 'pull_request_failed' }>;

const blocked = (more: Partial<Blocked> = {}): StuckReason => ({
  kind: 'blocked',
  stepId: 'implement',
  blockerKind: 'findings',
  summary: 'the tests fail',
  ...more,
});
const roundsOut = {
  rounds: 3,
  open: [{ severity: 'major', introduced: true, why: 'the case is missing' }],
  more: 0,
} as const satisfies Blocked['roundsOut'];
const pullRequestFailed = (more: Partial<PullRequestFailed> = {}): StuckReason => ({
  kind: 'pull_request_failed',
  stepId: 'open-pr',
  pullRequest,
  head: sha,
  rounds: 2,
  failed: [],
  more: 0,
  ...more,
});

/** One reason of each kind, on the same step where the kind has one. */
const ofEachKind: [string, StuckReason][] = [
  [
    'needs_input',
    {
      kind: 'needs_input',
      stepId: 'plan',
      questions: [
        { q: 'Keep it?', options: ['keep', 'remove'], recommended: 'keep', whyBlocking: 'x' },
      ],
    },
  ],
  ['blocked', blocked({ stepId: 'plan' })],
  [
    'attempts_exhausted',
    { kind: 'attempts_exhausted', stepId: 'plan', attempts: 3, lastReason: 'tests fail' },
  ],
  ['deadline_passed', { kind: 'deadline_passed', stepId: 'plan', deadlineAt: at }],
  ['waiting_for_session', { kind: 'waiting_for_session', stepId: 'plan' }],
  [
    'failing',
    { kind: 'failing', stepId: 'plan', pass: 'drive', summary: 'the reading failed', since: at },
  ],
  ['stalled', { kind: 'stalled', stepId: 'plan', lastProgressAt: at, turnsWithoutProgress: 0 }],
  ['routing', { kind: 'routing', deadlineAt: at }],
  ['pull_request_failed', pullRequestFailed({ stepId: 'plan' })],
  ['plan_review', { kind: 'plan_review', stepId: 'plan', attempt: 1 }],
  [
    'order_changed',
    {
      kind: 'order_changed',
      stepId: 'plan',
      changes: [{ what: 'title', at }],
      more: 0,
      upTo: at,
    },
  ],
  [
    'push_refused',
    {
      kind: 'push_refused',
      stepId: 'plan',
      commit: sha,
      findings: [{ commit: sha, place: 'a.ts', line: 1, kind: 'private key' }],
      more: 0,
    },
  ],
  ['stopped', { kind: 'stopped', stepId: 'plan', by: 'ada', via: 'terminal' }],
];

describe('stopFingerprint (ADR 1308a)', () => {
  it('is a text that is not empty', () => {
    for (const [kind, reason] of ofEachKind) {
      const fingerprint = stopFingerprint(reason);
      assert.equal(typeof fingerprint, 'string', kind);
      assert.notEqual(fingerprint, '', kind);
    }
  });

  it('is the same for the same reason, and leaves the reason as it was', () => {
    for (const [kind, reason] of ofEachKind) {
      const before = structuredClone(reason);
      assert.equal(stopFingerprint(reason), stopFingerprint(structuredClone(reason)), kind);
      assert.deepEqual(reason, before, kind);
    }
  });

  it('tells every kind of stop from every other, on the same step', () => {
    const fingerprints = ofEachKind.map(([, reason]) => stopFingerprint(reason));
    assert.equal(new Set(fingerprints).size, ofEachKind.length);
  });

  describe('a blocked stop', () => {
    it('is the same for two stops on the same step and kind of blocker with different summaries', () => {
      assert.equal(
        stopFingerprint(blocked({ summary: 'the tests fail' })),
        stopFingerprint(blocked({ summary: 'two other tests fail' })),
      );
    });

    it('differs when the kind of blocker differs', () => {
      assert.notEqual(
        stopFingerprint(blocked({ blockerKind: 'findings' })),
        stopFingerprint(blocked({ blockerKind: 'environment' })),
      );
    });

    it('differs when only one of the two ran out of rounds', () => {
      assert.notEqual(stopFingerprint(blocked({ roundsOut })), stopFingerprint(blocked()));
    });

    it('differs when only one of the two had its push rejected', () => {
      assert.notEqual(stopFingerprint(blocked({ pushRejected: true })), stopFingerprint(blocked()));
    });

    it('marks a rejected push after the rounds, as blocked:<step>:<blockerKind>:<open|rounds-out>:push-rejected', () => {
      assert.equal(
        stopFingerprint(blocked({ roundsOut, pushRejected: true })),
        'blocked:implement:findings:rounds-out:push-rejected',
      );
    });

    it('differs when the step differs', () => {
      assert.notEqual(
        stopFingerprint(blocked({ stepId: 'implement' })),
        stopFingerprint(blocked({ stepId: 'plan' })),
      );
    });
  });

  describe('a pull request that failed', () => {
    it('is the same for another head, pull request and failed check on the same step and cause', () => {
      const conflict = (tip: string, files: string[]) =>
        ({ kind: 'conflict', branch: 'main', tip, files }) as const;
      assert.equal(
        stopFingerprint(pullRequestFailed({ cause: conflict(sha, ['a.ts']) })),
        stopFingerprint(
          pullRequestFailed({
            cause: conflict('b'.repeat(40), ['b.ts', 'c.ts']),
            head: 'c'.repeat(40),
            pullRequest: 'https://github.com/acme/api/pull/9',
          }),
        ),
      );
    });

    it('differs when its cause differs', () => {
      assert.notEqual(
        stopFingerprint(pullRequestFailed({ cause: { kind: 'rerun' } })),
        stopFingerprint(pullRequestFailed({ cause: { kind: 'no_rerun' } })),
      );
    });

    it('differs from the same failure with no cause', () => {
      assert.notEqual(
        stopFingerprint(pullRequestFailed({ cause: { kind: 'rerun' } })),
        stopFingerprint(pullRequestFailed()),
      );
    });
  });

  it('is the same for two attempts that ran out on the same step with different last reasons', () => {
    assert.equal(
      stopFingerprint({ kind: 'attempts_exhausted', stepId: 'plan', attempts: 3, lastReason: 'a' }),
      stopFingerprint({ kind: 'attempts_exhausted', stepId: 'plan', attempts: 2, lastReason: 'b' }),
    );
  });

  it('is the same for two deadlines that passed on the same step at different times', () => {
    assert.equal(
      stopFingerprint({ kind: 'deadline_passed', stepId: 'plan', deadlineAt: at }),
      stopFingerprint({
        kind: 'deadline_passed',
        stepId: 'plan',
        deadlineAt: '2026-11-01T00:00:00.000Z',
      }),
    );
  });

  it('is the same for two stops by a person on the same step, and differs on another step', () => {
    const stopped = (stepId: string, by: string): StuckReason => ({
      kind: 'stopped',
      stepId,
      by,
      via: 'terminal',
    });
    assert.equal(
      stopFingerprint(stopped('plan', 'ada')),
      stopFingerprint(stopped('plan', 'grace')),
    );
    assert.notEqual(
      stopFingerprint(stopped('plan', 'ada')),
      stopFingerprint(stopped('implement', 'ada')),
    );
  });

  it('is the same for two batches that missed their routing deadline at different times', () => {
    assert.equal(
      stopFingerprint({ kind: 'routing', deadlineAt: at }),
      stopFingerprint({ kind: 'routing', deadlineAt: '2026-11-01T00:00:00.000Z' }),
    );
  });
});
