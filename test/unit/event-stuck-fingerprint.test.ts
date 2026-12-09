// A `batch.stuck` stores no fingerprint (ADR 1308a): the fold works it out from the stored reason,
// so a stop recorded before fingerprints existed loads as it is, and the strict schema refuses one
// that carries a `fingerprint`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const stuck = eventBuilders['batch.stuck']({
  reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt: '2026-10-15T11:00:00.000Z' },
});

describe('a batch.stuck and the fingerprint of its stop (ADR 1308a)', () => {
  it('loads with no fingerprint, as a stop stored before fingerprints existed', () => {
    const stored: unknown = JSON.parse(JSON.stringify(stuck));
    const parsed = Event.safeParse(stored);
    assert.equal(parsed.success, true, JSON.stringify(parsed.error?.issues));
    assert.deepEqual(parsed.data, stuck);
  });

  it('is refused when it carries a fingerprint, which is never stored', () => {
    const parsed = Event.safeParse({ ...stuck, fingerprint: 'deadline_passed:plan' });
    assert.equal(parsed.success, false);
    assert.deepEqual(
      parsed.error?.issues.map((issue) => issue.code),
      ['unrecognized_keys'],
    );
  });
});
