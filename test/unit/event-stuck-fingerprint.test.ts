// A `batch.stuck` records the fingerprint of its stop (ADR 1308a): a required field, with no form
// of the event that leaves it out.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Event } from '../../src/schemas/events.ts';

const stuck = {
  type: 'batch.stuck',
  batchId: 'b1',
  reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt: '2026-10-15T11:00:00.000Z' },
  options: ['retry'],
  remindAt: '2026-10-16T12:00:00.000Z',
  at: '2026-10-15T12:00:00.000Z',
};

describe('the fingerprint of a batch.stuck (ADR 1308a)', () => {
  it('is accepted on the event that records a stop', () => {
    const parsed = Event.safeParse({ ...stuck, fingerprint: 'deadline_passed:plan' });
    assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
    assert.deepEqual(parsed.data, { ...stuck, fingerprint: 'deadline_passed:plan' });
  });

  it('is required: an event without it is refused', () => {
    assert.equal(Event.safeParse(stuck).success, false);
  });
});
