// Which attempt afterDriverStop calls the retry of an attempt lost because its driver stopped:
// one condition of its guard per test, since `resumeOf` asks for a retry too and would hide a
// guard dropped here.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { afterDriverStop } from '../../src/engine/session-resume.ts';
import { expiredLeaseReason, lostReason } from '../../src/engine/supervisor.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { StepOutcome } from '../../src/schemas/step-outcome.ts';
import { eventBuilders } from '../helpers/events.ts';
import { batchOf, deadlineAt, fresh, plan, scheduled } from '../helpers/session-events.ts';

describe('afterDriverStop', () => {
  const lostFor = (reason: string): StepOutcome => ({
    kind: 'failed',
    retryable: true,
    reason: lostReason(reason),
  });
  const stopped = lostFor(expiredLeaseReason('cellar', new Date('2026-10-15T12:30:00.000Z')));
  const after = (events: Event[], attempt: number) =>
    afterDriverStop(batchOf(events), plan(attempt));

  it('is true for the retry of an attempt lost because its driver stopped', () => {
    assert.equal(after([...fresh(1, stopped), scheduled(2)], 2), true);
  });

  it('is false for an attempt that is no retry, though its driver stopped the one before it', () => {
    assert.equal(after([...fresh(1, stopped), scheduled(2, false)], 2), false);
  });

  it('is false for a retry of an attempt lost for another reason: its process may still run', () => {
    const other = lostFor('the worktree of the attempt is gone');
    assert.equal(after([...fresh(1, other), scheduled(2)], 2), false);
  });

  it('is false for a retry of an attempt that failed for its own reason', () => {
    const own: StepOutcome = { kind: 'failed', retryable: true, reason: 'crashed' };
    assert.equal(after([...fresh(1, own), scheduled(2)], 2), false);
  });

  it('is false for a retry whose attempt before it has not finished', () => {
    const running: Event[] = [
      eventBuilders['step.scheduled']({ ...plan(1), deadlineAt }),
      eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...plan(1) }),
      scheduled(2),
    ];
    assert.equal(after(running, 2), false);
  });

  it('is false for the first attempt, which has none before it', () => {
    assert.equal(after([scheduled(1, false)], 1), false);
  });
});
