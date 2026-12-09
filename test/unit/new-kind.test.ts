// Whether a stop is of a kind never seen (ADR 1308e). Across batches the fold keeps no sequence, so any
// stop of another batch in the store counts as earlier; only the stops of the same batch compare by their
// order. The mark shows what the store knows now: a kind is new only until another stop shares it. The
// stop itself and a reminder of it are no earlier stop.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isNewKind } from '../../src/cli/status.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const at = '2026-10-15T12:00:00.000Z';
const ordered = (batchId: string): Event =>
  eventBuilders['batch.ordered']({
    batchId,
    order: { issue: Number(batchId.split('-')[0]) },
    routeBy: at,
  });
const stuck = (batchId: string, reason: StuckReason): Event =>
  eventBuilders['batch.stuck']({ batchId, reason, options: ['retry', 'cancel'], remindAt: at, at });
const retried = (batchId: string): Event =>
  eventBuilders['batch.resumed']({ batchId, by: 'ada', via: 'terminal', action: 'retry' });
const cancelled = (batchId: string): Event =>
  eventBuilders['batch.cancelled']({ batchId, by: 'ada', via: 'terminal', at });

const deadline = (stepId = 'plan', deadlineAt = at): StuckReason => ({
  kind: 'deadline_passed',
  stepId,
  deadlineAt,
});
const blocked = (summary: string): StuckReason => ({
  kind: 'blocked',
  stepId: 'implement',
  blockerKind: 'findings',
  summary,
});

/** Whether the stop of `batchId` with fold order `order` is of a new kind, in the state `events` fold to. */
const isNew = (events: readonly Event[], batchId: string, order = 1): boolean => {
  const state = fold([...events]);
  const batch = state.batches.get(batchId);
  const stop = batch?.stops?.find((each) => each.order === order);
  assert.ok(batch !== undefined && stop !== undefined, `no stop ${order} of ${batchId}`);
  return isNewKind(state, batch, stop);
};

describe('isNewKind (ADR 1308e)', () => {
  it('is true for the only stop in the store: the stop itself is no earlier stop', () => {
    assert.equal(isNew([ordered('1-1'), stuck('1-1', deadline())], '1-1'), true);
  });

  it('is true for a stop that no earlier stop of another batch shares a fingerprint with', () => {
    const events = [
      ordered('1-1'),
      ordered('2-1'),
      stuck('1-1', blocked('the tests fail')),
      stuck('2-1', deadline()),
    ];
    assert.equal(isNew(events, '2-1'), true);
  });

  it('is false for a stop whose fingerprint an earlier stop of another batch had, though its summary differs', () => {
    const events = [
      ordered('1-1'),
      ordered('2-1'),
      stuck('1-1', blocked('the tests fail')),
      stuck('2-1', blocked('two other tests fail')),
    ];
    assert.equal(isNew(events, '2-1'), false);
  });

  it('is false for a stop whose fingerprint an earlier stop of another batch had, though its deadline time differs', () => {
    const events = [
      ordered('1-1'),
      ordered('2-1'),
      stuck('1-1', deadline('plan', at)),
      stuck('2-1', deadline('plan', '2026-10-16T12:00:00.000Z')),
    ];
    assert.equal(isNew(events, '2-1'), false);
  });

  it('is false for a stop whose fingerprint an earlier stop of the same batch had', () => {
    const events = [
      ordered('1-1'),
      stuck('1-1', blocked('the tests fail')),
      retried('1-1'),
      stuck('1-1', blocked('two other tests fail')),
    ];
    assert.equal(isNew(events, '1-1', 2), false);
  });

  it('is true for the first stop of a batch whose later stop has the same fingerprint', () => {
    const events = [
      ordered('1-1'),
      stuck('1-1', blocked('the tests fail')),
      retried('1-1'),
      stuck('1-1', blocked('two other tests fail')),
    ];
    assert.equal(isNew(events, '1-1', 1), true);
  });

  it('is true for a stop of a kind the batch had no stop of before, after a stop of another kind', () => {
    const events = [
      ordered('1-1'),
      stuck('1-1', deadline()),
      retried('1-1'),
      stuck('1-1', blocked('the tests fail')),
    ];
    assert.equal(isNew(events, '1-1', 2), true);
  });

  it('is false for the third stop of a batch whose first stop had its fingerprint, with another kind between', () => {
    const events = [
      ordered('1-1'),
      stuck('1-1', deadline()),
      retried('1-1'),
      stuck('1-1', blocked('the tests fail')),
      retried('1-1'),
      stuck('1-1', deadline('plan', '2026-10-17T12:00:00.000Z')),
    ];
    assert.equal(isNew(events, '1-1', 3), false);
    assert.equal(isNew(events, '1-1', 2), true);
  });

  it('is true for a stop that differs from an earlier stop of another batch in its step alone', () => {
    const events = [
      ordered('1-1'),
      ordered('2-1'),
      stuck('1-1', deadline('plan')),
      stuck('2-1', deadline('review')),
    ];
    assert.equal(isNew(events, '2-1'), true);
  });

  it('is true for a stop that a reminder of it follows: the reminder is no earlier stop', () => {
    const events = [ordered('1-1'), stuck('1-1', deadline()), stuck('1-1', deadline())];
    assert.equal(fold([...events]).batches.get('1-1')?.stops?.length, 1);
    assert.equal(isNew(events, '1-1'), true);
  });

  it('is false for a stop of a kind that only a stop before a reminder had, the reminder taking no number', () => {
    const events = [
      ordered('1-1'),
      stuck('1-1', deadline()),
      stuck('1-1', deadline()),
      retried('1-1'),
      stuck('1-1', deadline('plan', '2026-10-17T12:00:00.000Z')),
    ];
    assert.equal(isNew(events, '1-1', 2), false);
  });

  it('counts an earlier stop of a batch that a person cancelled', () => {
    const events = [
      ordered('1-1'),
      ordered('2-1'),
      stuck('1-1', deadline()),
      cancelled('1-1'),
      stuck('2-1', deadline()),
    ];
    assert.equal(isNew(events, '2-1'), false);
  });

  it('reads a batch that has no stop as having none to share a fingerprint with', () => {
    const events = [ordered('1-1'), ordered('2-1'), stuck('2-1', deadline())];
    assert.equal(isNew(events, '2-1'), true);
  });
});
