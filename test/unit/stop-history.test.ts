// The history of stops over every batch the store holds, by fingerprint (ADR 1308b): how many
// stops, in which batches, how many a person resolved, and how many of those worked or failed.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyState, fold, type State } from '../../src/engine/fold.ts';
import { stopFingerprint } from '../../src/engine/stop-fingerprint.ts';
import { stopHistory } from '../../src/engine/stop-history.ts';
import type { Event, StuckReason } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';

const at = '2026-10-15T12:00:00.000Z';
const ordered = (batchId: string): Event =>
  eventBuilders['batch.ordered']({ batchId, order: { issue: 1 }, routeBy: at });
const stuck = (reason: StuckReason, batchId: string): Event =>
  eventBuilders['batch.stuck']({ batchId, reason, options: ['retry', 'cancel'], remindAt: at, at });
const blocked = (summary: string): StuckReason => ({
  kind: 'blocked',
  stepId: 'implement',
  blockerKind: 'findings',
  summary,
});
const deadline: StuckReason = { kind: 'deadline_passed', stepId: 'plan', deadlineAt: at };
const blockedPrint = stopFingerprint(blocked('x'));
const deadlinePrint = stopFingerprint(deadline);

const ran = (
  stepId: string,
  attempt: number,
  batchId: string,
  worked = true,
  how: { retry?: true } = {},
): Event[] => {
  const ref = { batchId, stepId, attempt };
  return [
    eventBuilders['step.scheduled']({ ...ref, ...how }),
    eventBuilders['step.started'](ref),
    eventBuilders['step.finished']({
      ...ref,
      outcome: worked
        ? { kind: 'succeeded', output: null }
        : { kind: 'failed', retryable: false, reason: 'the tests fail' },
    }),
  ];
};
const rewoundTo = (stepId: string, batchId: string, by = 'alice'): Event =>
  eventBuilders['batch.rewound']({ batchId, toStepId: stepId, by, via: 'terminal', shas: {} });
const retried = (batchId: string, by = 'bob'): Event =>
  eventBuilders['batch.resumed']({ batchId, by, via: 'comment', action: 'retry' });

// Batch b1 stops three times: a person rewinds it for the first and the step fails again, a person
// retries it for the second and the step succeeds, and the third is for a deadline and is still
// open. Batch b2 stops once, the same way as b1's first, and is still open.
const twoBatches = (): Event[] => [
  ordered('b1'),
  ordered('b2'),
  ...ran('implement', 1, 'b1', false),
  stuck(blocked('the tests fail'), 'b1'),
  rewoundTo('implement', 'b1'),
  ...ran('implement', 2, 'b1', false),
  stuck(blocked('two other tests fail'), 'b1'),
  retried('b1'),
  ...ran('implement', 3, 'b1', true, { retry: true }),
  stuck(deadline, 'b1'),
  ...ran('implement', 1, 'b2', false),
  stuck(blocked('the tests fail'), 'b2'),
];
const historyOf = (events: readonly Event[]) => stopHistory(fold([...events]));

describe('the history of stops by fingerprint (ADR 1308b)', () => {
  it('is empty for a store with no stop', () => {
    assert.deepEqual([...stopHistory(emptyState)], []);
    assert.deepEqual([...historyOf([ordered('b1'), ordered('b2')])], []);
  });

  it('holds one entry for each fingerprint the batches stopped with', () => {
    assert.deepEqual(
      [...historyOf(twoBatches()).keys()].sort(),
      [blockedPrint, deadlinePrint].sort(),
    );
  });

  it('counts the stops of a fingerprint over every batch, and in each batch', () => {
    const entry = historyOf(twoBatches()).get(blockedPrint);
    assert.equal(entry?.stops, 3);
    assert.deepEqual(
      entry?.perBatch,
      new Map([
        ['b1', 2],
        ['b2', 1],
      ]),
    );
  });

  it('counts the stops a person resolved, and how many of those worked and failed', () => {
    const entry = historyOf(twoBatches()).get(blockedPrint);
    // The rewind failed, the retry worked, and b2's stop is open.
    assert.deepEqual([entry?.resolved, entry?.worked, entry?.failed], [2, 1, 1]);
  });

  it('counts a stop that is still open as a stop and as nothing else', () => {
    assert.deepEqual(historyOf(twoBatches()).get(deadlinePrint), {
      stops: 1,
      perBatch: new Map([['b1', 1]]),
      resolved: 0,
      worked: 0,
      failed: 0,
    });
  });

  it('counts a resolved stop whose result is not yet known as resolved, not worked or failed', () => {
    const events = [
      ordered('b1'),
      ...ran('implement', 1, 'b1', false),
      stuck(blocked('the tests fail'), 'b1'),
      rewoundTo('implement', 'b1'),
    ];
    const entry = historyOf(events).get(blockedPrint);
    assert.deepEqual([entry?.stops, entry?.resolved, entry?.worked, entry?.failed], [1, 1, 0, 0]);
  });

  it('counts the stops of a batch that a person cancelled', () => {
    const events = [
      ordered('b1'),
      stuck(deadline, 'b1'),
      eventBuilders['batch.cancelled']({ batchId: 'b1', by: 'alice', via: 'terminal', at }),
    ];
    const entry = historyOf(events).get(deadlinePrint);
    assert.equal(entry?.stops, 1);
    assert.equal(entry?.resolved, 1);
  });

  it('counts a reminder of a stop as no stop of its own', () => {
    const events = [
      ordered('b1'),
      stuck(deadline, 'b1'),
      stuck(deadline, 'b1'),
      stuck(deadline, 'b1'),
    ];
    assert.equal(historyOf(events).get(deadlinePrint)?.stops, 1);
  });

  it('puts stops of one structure and different summaries under one fingerprint', () => {
    const events = [
      ordered('b1'),
      stuck(blocked('the tests fail'), 'b1'),
      retried('b1'),
      stuck(blocked('the build is red'), 'b1'),
    ];
    const history = historyOf(events);
    assert.equal(history.size, 1);
    assert.equal(history.get(blockedPrint)?.stops, 2);
  });

  it('reads the state it is given and leaves it as it was', () => {
    const state: State = fold(twoBatches());
    const before = structuredClone(state);
    stopHistory(state);
    assert.deepEqual(state, before);
  });

  it('counts every stop of every batch in the store once', () => {
    const state = fold(twoBatches());
    const total = [...stopHistory(state).values()].reduce((sum, { stops }) => sum + stops, 0);
    const held = [...state.batches.values()].reduce(
      (sum, { stops }) => sum + (stops?.length ?? 0),
      0,
    );
    assert.equal(total, held);
    assert.equal(total, 4);
  });
});
