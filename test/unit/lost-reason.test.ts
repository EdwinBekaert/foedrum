// The words of a lost attempt's end and how they are read back (ADR 0027, ADR 0529): what decide
// records, the owner whose lease ran out, the plain words a person reads, and whether the end counts
// against no retry. Pure functions of strings and outcomes: no clock, no store (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  lostBecause,
  lostLeaseOwner,
  lostReason,
  lostToStoppedDriver,
} from '../../src/engine/lost-reason.ts';
import { expiredLeaseReason } from '../../src/engine/supervisor.ts';
import { CELLAR_OWNER } from '../../src/schemas/commands.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';

const expiredAt = new Date('2026-10-31T14:05:04.640Z');
const leaseLost = (owner: string): string => lostReason(expiredLeaseReason(owner, expiredAt));
const failed = (reason: string): StepOutcome => ({ kind: 'failed', retryable: true, reason });

describe('lostReason', () => {
  it('says the attempt was lost, then why', () => {
    assert.equal(lostReason('its worktree is gone'), 'the attempt was lost: its worktree is gone');
  });

  it("is what the supervisor records for an attempt whose owner's lease ran out", () => {
    assert.equal(
      leaseLost('driver-7'),
      'the attempt was lost: the lease of driver-7 expired at 2026-10-31T14:05:04.640Z',
    );
  });
});

describe('lostLeaseOwner', () => {
  it('gives the owner whose lease ran out', () => {
    assert.equal(lostLeaseOwner(leaseLost('driver-7')), 'driver-7');
    assert.equal(lostLeaseOwner(leaseLost(CELLAR_OWNER)), CELLAR_OWNER);
  });

  it('gives an owner whose name has spaces and digits whole', () => {
    assert.equal(lostLeaseOwner(leaseLost('serve 4071 on host-2')), 'serve 4071 on host-2');
  });

  it('gives none for a reason that is no lost lease', () => {
    for (const reason of [
      lostReason('the process died'),
      // The lease words without the lost attempt's.
      expiredLeaseReason('driver-7', expiredAt),
      // A time that is not the one the supervisor writes.
      lostReason('the lease of driver-7 expired at 2026-10-31T14:05:04Z'),
      // More after the time, or before the words.
      `${leaseLost('driver-7')} and more`,
      `Note: ${leaseLost('driver-7')}`,
      // No owner.
      lostReason('the lease of  expired at 2026-10-31T14:05:04.640Z'),
      '',
    ]) {
      assert.equal(lostLeaseOwner(reason), undefined, reason);
    }
  });
});

describe('lostBecause', () => {
  it("names the driver's stop in plain words, with no owner and no time", () => {
    const words = lostBecause(leaseLost('driver-7'));
    assert.equal(words, 'the driver running it stopped, so its lease ran out');
    assert.doesNotMatch(words ?? '', /driver-7|2026/);
  });

  it("names the Cellar when the Cellar's lease ran out", () => {
    assert.equal(
      lostBecause(leaseLost(CELLAR_OWNER)),
      'the Cellar running it stopped, so its lease ran out',
    );
  });

  it('gives none for any other reason, which reads as it was recorded', () => {
    assert.equal(lostBecause(lostReason('the process died')), undefined);
    assert.equal(lostBecause('the brewer found nothing to do'), undefined);
  });
});

describe('lostToStoppedDriver', () => {
  it('is true for the failed end of an attempt whose driver stopped', () => {
    assert.equal(lostToStoppedDriver(failed(leaseLost('driver-7'))), true);
    assert.equal(lostToStoppedDriver(failed(leaseLost(CELLAR_OWNER))), true);
    // Whether the attempt would retry is no part of it.
    assert.equal(
      lostToStoppedDriver({ kind: 'failed', retryable: false, reason: leaseLost('driver-7') }),
      true,
    );
  });

  it('is false for an attempt lost for another reason, which is a failure', () => {
    assert.equal(lostToStoppedDriver(failed(lostReason('the process died'))), false);
    assert.equal(lostToStoppedDriver(failed('the brewer ran out of turns')), false);
  });

  it('is false for an end that is no failure, whatever it holds', () => {
    assert.equal(lostToStoppedDriver({ kind: 'succeeded', output: leaseLost('driver-7') }), false);
  });
});
