// The time a batch has brewed: the time its attempts cover, to now while one runs, and
// standing still while none does.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import { brewedMs } from '../../src/engine/brewed-time.ts';
import type { Attempt, Batch, Lane, Step } from '../../src/engine/fold.ts';
import { expiredLeaseReason, lostReason } from '../../src/engine/supervisor.ts';
import type { Lease } from '../../src/schemas/store.ts';

const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const iso = (seconds: number): string => new Date(T0 + seconds * 1000).toISOString();
const at = (seconds: number): number => T0 + seconds * 1000;
const deadlineAt = iso(100_000);

const scheduled = (attempt: number): Attempt => ({ phase: 'scheduled', attempt, deadlineAt });
const started = (attempt: number, from: number, more: { abandoned?: true } = {}): Attempt => ({
  phase: 'started',
  attempt,
  deadlineAt,
  startedAt: iso(from),
  ...more,
});
const finished = (attempt: number, from: number, to: number): Attempt => ({
  phase: 'finished',
  attempt,
  deadlineAt,
  startedAt: iso(from),
  finishedAt: iso(to),
  outcome: { kind: 'succeeded', output: {} },
});

const stepOf = (id: string, ...attempts: Attempt[]): [string, Step] => [
  id,
  { id, inputs: [], attempts: new Map(attempts.map((each) => [each.attempt, each])) },
];
const batchOf = (lane: Lane, steps: [string, Step][], stoppedAt?: string): Batch => ({
  id: '12-1',
  issue: 12,
  recipe: { name: 'nip', reason: 'label', source: 'label' },
  lane,
  steps: new Map(steps),
  rewinds: [],
  ...(stoppedAt === undefined ? {} : { stoppedAt }),
});
const brewing: Lane = { kind: 'brewing' };

describe('brewedMs (ADR 1210)', () => {
  it('is none while no attempt has started, an attempt only scheduled included', () => {
    assert.equal(brewedMs(batchOf(brewing, []), at(50)), undefined);
    assert.equal(brewedMs(batchOf(brewing, [stepOf('plan', scheduled(1))]), at(50)), undefined);
  });

  it('counts a running attempt to the instant given', () => {
    const batch = batchOf(brewing, [stepOf('plan', started(1, 10))]);
    assert.equal(brewedMs(batch, at(70)), 60_000);
    assert.equal(brewedMs(batch, at(130)), 120_000);
  });

  it('counts a finished attempt from its start to its end, whatever the instant', () => {
    const batch = batchOf(brewing, [stepOf('plan', finished(1, 10, 40))]);
    assert.equal(brewedMs(batch, at(500)), 30_000);
  });

  it('adds up attempts that follow each other, and leaves out the time between them', () => {
    const batch = batchOf(brewing, [
      stepOf('plan', finished(1, 0, 60)),
      stepOf('implement', finished(1, 3_600, 3_660), started(2, 7_200)),
    ]);
    assert.equal(brewedMs(batch, at(7_230)), 60_000 + 60_000 + 30_000);
  });

  it('counts the time two attempts share once, whichever comes first in the steps', () => {
    // Listed out of order: the later start first. 0-60 and 30-90 cover 90 s, with 10-20 inside both.
    const batch = batchOf(brewing, [
      stepOf('security', finished(1, 30, 90)),
      stepOf('correctness', finished(1, 0, 60)),
      stepOf('style', finished(1, 10, 20)),
    ]);
    assert.equal(brewedMs(batch, at(500)), 90_000);
  });

  it('ends an attempt a Stuck batch abandoned at the batch’s last stop, though it brews again', () => {
    const batch = batchOf(
      brewing,
      [stepOf('implement', started(1, 0, { abandoned: true }), started(2, 600))],
      iso(100),
    );
    // The first ran 100 s to the stop; the second has run 30 s since.
    assert.equal(brewedMs(batch, at(630)), 100_000 + 30_000);
  });

  it('stands still in a lane that is not brewing, at the batch’s stop', () => {
    const lane: Lane = { kind: 'cancelled', by: 'ann', via: 'terminal' };
    const batch = batchOf(lane, [stepOf('implement', started(1, 0))], iso(40));
    assert.equal(brewedMs(batch, at(40)), 40_000);
    assert.equal(brewedMs(batch, at(4_000)), 40_000);
  });

  it('counts nothing for an unfinished attempt of a batch that records no stop', () => {
    const lane: Lane = { kind: 'cancelled', by: 'ann', via: 'terminal' };
    assert.equal(brewedMs(batchOf(lane, [stepOf('implement', started(1, 0))]), at(4_000)), 0);
  });

  describe('an attempt lost because its driver stopped (#1754)', () => {
    const hours = (n: number): number => n * 3_600;
    /** An attempt that failed retryably with `reason` at `to`, started at `from`, in seconds from T0. */
    const failedWith = (attempt: number, from: number, to: number, reason: string): Attempt => ({
      phase: 'finished',
      attempt,
      deadlineAt,
      startedAt: iso(from),
      finishedAt: iso(to),
      outcome: { kind: 'failed', retryable: true, reason },
    });
    /** An attempt lost at `to`, whose lease expired at `expiredAt`, both in seconds from T0. */
    const lost = (attempt: number, from: number, to: number, expiredAt: number): Attempt =>
      failedWith(
        attempt,
        from,
        to,
        lostReason(expiredLeaseReason('cellar', new Date(at(expiredAt)))),
      );

    it('ends where its lease expired, not where the next serve recorded the loss', () => {
      // The serve died ten minutes after the attempt started; the next one lost it nine hours on.
      const batch = batchOf(brewing, [stepOf('plan', lost(1, 0, hours(9), 600))]);
      assert.equal(brewedMs(batch, at(hours(20))), 600_000);
    });

    it('leaves the hours the driver was down out of what the retry adds', () => {
      const batch = batchOf(brewing, [
        stepOf('plan', lost(1, 0, hours(9), 600), started(2, hours(9))),
      ]);
      assert.equal(brewedMs(batch, at(hours(9) + 30)), 600_000 + 30_000);
    });

    it('counts a lost attempt to its recorded end when its lease expired after it: regression test', () => {
      const batch = batchOf(brewing, [stepOf('plan', lost(1, 0, 60, 600))]);
      assert.equal(brewedMs(batch, at(hours(1))), 60_000);
    });

    it('counts an attempt lost for another reason to its recorded end: regression test', () => {
      const other = failedWith(1, 0, hours(9), lostReason('the worktree of the attempt is gone'));
      const batch = batchOf(brewing, [stepOf('plan', other)]);
      assert.equal(brewedMs(batch, at(hours(20))), hours(9) * 1000);
    });
  });

  describe('a started attempt whose lease lapsed (#1754)', () => {
    const leaseOf = (attempt: number, expiredAt: number, stepId = 'plan'): Lease => ({
      attemptKey: attemptKey.encode({ batchId: '12-1', stepId, attempt }),
      owner: 'cellar',
      expiresAt: new Date(at(expiredAt)),
    });

    it('counts only up to the expiry of its lease', () => {
      const batch = batchOf(brewing, [stepOf('plan', started(1, 0))]);
      assert.equal(brewedMs(batch, at(9 * 3_600), [leaseOf(1, 600)]), 600_000);
    });

    it('counts only up to the expiry of the lease of that attempt, among leases of others', () => {
      const batch = batchOf(brewing, [stepOf('plan', started(2, 1_000))]);
      const leases = [leaseOf(1, 1_200), leaseOf(2, 1_600, 'implement'), leaseOf(2, 1_300)];
      assert.equal(brewedMs(batch, at(9 * 3_600), leases), 300_000);
    });

    it('counts to the instant given while its lease has not lapsed: regression test', () => {
      const batch = batchOf(brewing, [stepOf('plan', started(1, 0))]);
      assert.equal(brewedMs(batch, at(300), [leaseOf(1, 600)]), 300_000);
    });

    it('counts to the instant given when the lease held is that of another attempt: regression test', () => {
      const batch = batchOf(brewing, [stepOf('plan', started(1, 0))]);
      assert.equal(brewedMs(batch, at(900), [leaseOf(1, 600, 'implement')]), 900_000);
    });
  });
});
