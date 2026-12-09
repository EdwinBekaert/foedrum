// The stops the fold keeps of a batch for its fingerprints (ADR 1308a): each one with its fold
// order and the fingerprint the fold works out from its stored reason, and no reminder of a stop
// among them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { stopFingerprint } from '../../src/engine/stop-fingerprint.ts';
import { Event, type StuckReason } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const at = '2026-10-15T12:00:00.000Z';
const ordered = (batchId = 'b1'): Event =>
  eventBuilders['batch.ordered']({ batchId, order: { issue: 1 }, routeBy: at });
const stuck = (reason: StuckReason, batchId = 'b1'): Event =>
  eventBuilders['batch.stuck']({ batchId, reason, options: ['retry', 'cancel'], remindAt: at, at });
const retried = (batchId = 'b1'): Event =>
  eventBuilders['batch.resumed']({ batchId, by: 'ada', via: 'terminal', action: 'retry' });

const blocked = (summary: string): StuckReason => ({
  kind: 'blocked',
  stepId: 'implement',
  blockerKind: 'findings',
  summary,
});
const deadline: StuckReason = { kind: 'deadline_passed', stepId: 'plan', deadlineAt: at };
const stopped: StuckReason = { kind: 'stopped', stepId: 'plan', by: 'ada', via: 'terminal' };

const stopsOf = (events: readonly Event[], batchId = 'b1') =>
  fold([...events]).batches.get(batchId)?.stops;

describe('the stops the fold keeps of a batch (ADR 1308a)', () => {
  it('keeps a stop with its reason, its fingerprint and its order, counted from 1', () => {
    assert.deepEqual(stopsOf([ordered(), stuck(deadline)]), [
      { order: 1, fingerprint: stopFingerprint(deadline), reason: deadline },
    ]);
  });

  it('gives a stop stored before fingerprints existed the fingerprint of its reason', () => {
    const stored = Event.parse(
      JSON.parse(
        '{"type":"batch.stuck","batchId":"b1","reason":{"kind":"deadline_passed","stepId":"plan","deadlineAt":"2026-10-15T12:00:00.000Z"},"options":["retry","cancel"],"remindAt":"2026-10-15T12:00:00.000Z","at":"2026-10-15T12:00:00.000Z"}',
      ),
    );
    assert.deepEqual(stopsOf([ordered(), stored]), [
      { order: 1, fingerprint: 'deadline_passed:plan', reason: deadline },
    ]);
  });

  it("keeps each of a batch's stops, earlier ones first, after the batch moved on from them", () => {
    const first = blocked('the tests fail');
    assert.deepEqual(
      stopsOf([ordered(), stuck(first), retried(), stuck(deadline), retried(), stuck(stopped)]),
      [
        { order: 1, fingerprint: stopFingerprint(first), reason: first },
        { order: 2, fingerprint: stopFingerprint(deadline), reason: deadline },
        { order: 3, fingerprint: stopFingerprint(stopped), reason: stopped },
      ],
    );
  });

  it('keeps two stops of the same structure apart, each with its own order and reason', () => {
    const [one, two] = [blocked('the tests fail'), blocked('two other tests fail')];
    const stops = stopsOf([ordered(), stuck(one), retried(), stuck(two)]);
    assert.deepEqual(
      stops?.map(({ order, reason }) => [order, reason]),
      [
        [1, one],
        [2, two],
      ],
    );
    assert.equal(stops?.[0]?.fingerprint, stops?.[1]?.fingerprint);
  });

  it('counts a reminder of a stop as no stop of its own', () => {
    const stops = stopsOf([ordered(), stuck(deadline), stuck(deadline), stuck(deadline)]);
    assert.deepEqual(
      stops?.map(({ order }) => order),
      [1],
    );
  });

  it('numbers the stop after a reminded one as the next, with no number skipped', () => {
    const stops = stopsOf([
      ordered(),
      stuck(deadline),
      stuck(deadline),
      retried(),
      stuck(blocked('the tests fail')),
      stuck(blocked('the tests fail')),
    ]);
    assert.deepEqual(
      stops?.map(({ order, reason }) => [order, reason.kind]),
      [
        [1, 'deadline_passed'],
        [2, 'blocked'],
      ],
    );
  });

  it('keeps the stops of each batch apart, each counted from 1', () => {
    const events = [
      ordered('b1'),
      ordered('b2'),
      stuck(deadline, 'b1'),
      stuck(stopped, 'b2'),
      retried('b1'),
      stuck(blocked('the tests fail'), 'b1'),
    ];
    assert.deepEqual(
      stopsOf(events, 'b1')?.map(({ order, reason }) => [order, reason.kind]),
      [
        [1, 'deadline_passed'],
        [2, 'blocked'],
      ],
    );
    assert.deepEqual(
      stopsOf(events, 'b2')?.map(({ order, reason }) => [order, reason.kind]),
      [[1, 'stopped']],
    );
  });

  it('keeps the stops of a batch that a person cancelled', () => {
    const cancelled = eventBuilders['batch.cancelled']({
      batchId: 'b1',
      by: 'ada',
      via: 'terminal',
      at,
    });
    assert.deepEqual(
      stopsOf([ordered(), stuck(deadline), cancelled])?.map(({ order }) => order),
      [1],
    );
  });
});
