// The time a Stuck batch has brewed: it ends at the Stuck that abandoned the attempt, and
// neither a reminder of that Stuck nor a cancel after it moves it.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { brewedMs } from '../../src/engine/brewed-time.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const iso = (seconds: number): string => new Date(T0 + seconds * 1000).toISOString();

const batchId = '12-1';
/** The fields of the Stuck of the blocked implement attempt, recorded `seconds` after T0. */
const stuckAt = (
  seconds: number,
): Omit<Extract<Event, { type: 'batch.stuck' }>, 'type' | 'fingerprint'> => ({
  at: iso(seconds),
  batchId,
  reason: { kind: 'blocked', stepId: 'implement', blockerKind: 'findings', summary: 'denied' },
  options: ['retry', 'cancel'],
  remindAt: iso(seconds + 86_400),
});
const brewed = (events: readonly Event[], seconds: number): number | undefined => {
  const batch = fold([
    eventBuilders['batch.ordered']({
      batchId,
      order: { issue: 12 },
      routeBy: iso(500_000),
      at: iso(0),
    }),
    eventBuilders['step.scheduled']({
      batchId,
      stepId: 'implement',
      attempt: 1,
      deadlineAt: iso(400_000),
    }),
    eventBuilders['step.started']({ batchId, stepId: 'implement', attempt: 1, at: iso(10) }),
    ...events,
  ]).batches.get(batchId);
  assert.ok(batch, 'the batch exists');
  return brewedMs(batch, T0 + seconds * 1000);
};
const stuck = eventBuilders['batch.stuck'];

describe('the brewed time of a Stuck batch (ADR 1210)', () => {
  it('ends at the Stuck that abandoned the attempt, whenever the board is drawn', () => {
    assert.equal(brewed([stuck(stuckAt(100))], 150), 90_000);
    assert.equal(brewed([stuck(stuckAt(100))], 90_000), 90_000);
  });

  it('is the same after a reminder of the Stuck, which records it again later', () => {
    assert.equal(brewed([stuck(stuckAt(100)), stuck(stuckAt(86_500))], 90_000), 90_000);
  });

  it('is the same after a cancel of the Stuck batch', () => {
    const cancel = eventBuilders['batch.cancelled']({
      at: iso(90_000),
      batchId,
      by: 'ann',
      via: 'terminal',
    });
    assert.equal(brewed([stuck(stuckAt(100)), stuck(stuckAt(86_500)), cancel], 200_000), 90_000);
  });

  it('ends an attempt of a batch cancelled while brewing at the cancel', () => {
    const cancel = eventBuilders['batch.cancelled']({
      at: iso(70),
      batchId,
      by: 'ann',
      via: 'terminal',
    });
    assert.equal(brewed([cancel], 200_000), 60_000);
  });
});
