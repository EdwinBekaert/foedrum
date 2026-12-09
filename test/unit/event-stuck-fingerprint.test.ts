// A `batch.stuck` records the fingerprint of its stop (ADR 1308a): a required field, with no form
// of the event that leaves it out.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const stuck = {
  ...eventBuilders['batch.stuck']({
    reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt: '2026-10-15T11:00:00.000Z' },
  }),
  fingerprint: 'deadline_passed:plan',
};

describe('the fingerprint of a batch.stuck (ADR 1308a)', () => {
  it('is accepted on the event that records a stop', () => {
    const parsed = Event.safeParse(stuck);
    assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
    assert.deepEqual(parsed.data, stuck);
  });

  it('is required: an event without it is refused', () => {
    const { fingerprint: _recorded, ...without } = stuck;
    const parsed = Event.safeParse(without);
    assert.equal(parsed.success, false);
    assert.deepEqual(
      parsed.error?.issues.map((issue) => issue.path),
      [['fingerprint']],
    );
  });
});
