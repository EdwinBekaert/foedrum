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
        {
          order: 1,
          fingerprint: stopFingerprint(first),
          reason: first,
          resolution: { command: 'retry', by: 'ada', via: 'terminal' },
        },
        {
          order: 2,
          fingerprint: stopFingerprint(deadline),
          reason: deadline,
          // The batch stopped at the step it was retried at.
          resolution: { command: 'retry', by: 'ada', via: 'terminal', worked: false },
        },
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

// The command of a person that resolved each stop, and whether it worked (ADR 1308b).

/** An attempt of `stepId` that ends as it worked or failed. */
const ran = (
  stepId: string,
  attempt: number,
  worked = true,
  how: { retry?: true } = {},
  batchId = 'b1',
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
const rewoundTo = (stepId: string, batchId = 'b1'): Event =>
  eventBuilders['batch.rewound']({
    batchId,
    toStepId: stepId,
    by: 'alice',
    via: 'terminal',
    shas: {},
  });
const resolutionOf = (events: readonly Event[], order = 1, batchId = 'b1') =>
  stopsOf(events, batchId)?.[order - 1]?.resolution;

// A batch whose implement step failed, and which stopped for it.
const stoppedAtImplement = (): Event[] => [
  ordered(),
  ...ran('implement', 1, false),
  stuck(blocked('the tests fail')),
];

describe('the resolution a stop keeps (ADR 1308b)', () => {
  it('leaves a stop open with no resolution', () => {
    assert.equal(resolutionOf(stoppedAtImplement()), undefined);
    assert.equal(stopsOf(stoppedAtImplement())?.length, 1);
  });

  it('records a rewind with its step and who chose it and from where, not yet known to work', () => {
    assert.deepEqual(resolutionOf([...stoppedAtImplement(), rewoundTo('implement')]), {
      command: 'rewind',
      toStepId: 'implement',
      by: 'alice',
      via: 'terminal',
    });
  });

  it('records a rewind to an earlier step than the one that stopped', () => {
    const events = [
      ordered(),
      ...ran('plan', 1),
      ...ran('implement', 1, false),
      stuck(blocked('the tests fail')),
      rewoundTo('plan'),
    ];
    assert.deepEqual(resolutionOf(events), {
      command: 'rewind',
      toStepId: 'plan',
      by: 'alice',
      via: 'terminal',
    });
  });

  it('marks a rewind as worked once the step it went back to succeeds', () => {
    const events = [...stoppedAtImplement(), rewoundTo('implement'), ...ran('implement', 2)];
    assert.deepEqual(resolutionOf(events), {
      command: 'rewind',
      toStepId: 'implement',
      by: 'alice',
      via: 'terminal',
      worked: true,
    });
  });

  it('leaves a rewind not yet known to work while the step it went back to fails', () => {
    const events = [...stoppedAtImplement(), rewoundTo('implement'), ...ran('implement', 2, false)];
    assert.equal(resolutionOf(events)?.worked, undefined);
    assert.equal(resolutionOf(events)?.command, 'rewind');
  });

  it('leaves a rewind not yet known to work when another step succeeds', () => {
    const events = [
      ordered(),
      ...ran('plan', 1),
      ...ran('implement', 1, false),
      stuck(blocked('the tests fail')),
      rewoundTo('implement'),
      ...ran('plan', 2),
    ];
    assert.equal(resolutionOf(events)?.worked, undefined);
    assert.equal(resolutionOf(events)?.command, 'rewind');
  });

  it('marks a rewind as failed when the batch stops at the step it went back to again', () => {
    const events = [
      ...stoppedAtImplement(),
      rewoundTo('implement'),
      ...ran('implement', 2, false),
      stuck(blocked('two other tests fail')),
    ];
    assert.deepEqual(resolutionOf(events), {
      command: 'rewind',
      toStepId: 'implement',
      by: 'alice',
      via: 'terminal',
      worked: false,
    });
    assert.equal(stopsOf(events)?.length, 2);
    assert.equal(resolutionOf(events, 2), undefined);
  });

  it('marks a rewind as failed at a stop of another kind at the same step', () => {
    const events = [
      ...stoppedAtImplement(),
      rewoundTo('implement'),
      ...ran('implement', 2, false),
      stuck({
        kind: 'attempts_exhausted',
        stepId: 'implement',
        attempts: 2,
        lastReason: 'the tests fail',
      }),
    ];
    assert.equal(resolutionOf(events)?.worked, false);
  });

  it('keeps a rewind that worked as worked when the batch stops at that step later', () => {
    const events = [
      ...stoppedAtImplement(),
      rewoundTo('implement'),
      ...ran('implement', 2),
      stuck(blocked('two other tests fail')),
    ];
    assert.equal(resolutionOf(events)?.worked, true);
    assert.equal(resolutionOf(events, 2), undefined);
  });

  it('marks a retry as worked once the step it retried succeeds', () => {
    const events = [
      ...stoppedAtImplement(),
      retried(),
      ...ran('implement', 2, true, { retry: true }),
    ];
    assert.deepEqual(resolutionOf(events), {
      command: 'retry',
      by: 'ada',
      via: 'terminal',
      worked: true,
    });
  });

  for (const action of ['skip', 'answer', 'recipe', 'lauter'] as const) {
    it(`records a ${action} with who chose it and from where`, () => {
      const resumed = eventBuilders['batch.resumed']({
        batchId: 'b1',
        by: 'alice',
        via: 'comment',
        action,
      });
      assert.deepEqual(resolutionOf([...stoppedAtImplement(), resumed]), {
        command: action,
        by: 'alice',
        via: 'comment',
      });
    });
  }

  it("records a person's cancel of a stopped batch, which has no worked", () => {
    const cancelled = eventBuilders['batch.cancelled']({
      batchId: 'b1',
      by: 'alice',
      via: 'dashboard',
      at,
    });
    assert.deepEqual(resolutionOf([...stoppedAtImplement(), cancelled]), {
      command: 'cancel',
      by: 'alice',
      via: 'dashboard',
    });
  });

  it('records a resolution on the stop it resolved, not on a later one', () => {
    const events = [
      ...stoppedAtImplement(),
      rewoundTo('implement'),
      ...ran('implement', 2),
      stuck(deadline),
      retried(),
    ];
    assert.deepEqual(
      stopsOf(events)?.map(({ order, resolution }) => [order, resolution?.command]),
      [
        [1, 'rewind'],
        [2, 'retry'],
      ],
    );
  });

  it('leaves the resolution of an earlier stop as it was when a person cancels a brewing batch', () => {
    const cancelled = eventBuilders['batch.cancelled']({
      batchId: 'b1',
      by: 'alice',
      via: 'dashboard',
      at,
    });
    const events = [
      ...stoppedAtImplement(),
      rewoundTo('implement'),
      ...ran('implement', 2),
      cancelled,
    ];
    assert.deepEqual(resolutionOf(events), {
      command: 'rewind',
      toStepId: 'implement',
      by: 'alice',
      via: 'terminal',
      worked: true,
    });
    assert.equal(stopsOf(events)?.length, 1);
  });

  it('keeps the resolutions of each batch apart', () => {
    const events = [
      ordered('b1'),
      ordered('b2'),
      stuck(deadline, 'b1'),
      stuck(deadline, 'b2'),
      retried('b1'),
    ];
    assert.equal(resolutionOf(events, 1, 'b1')?.command, 'retry');
    assert.equal(resolutionOf(events, 1, 'b2'), undefined);
  });

  it('writes the resolution into a new state and leaves the state it continued from as it was', () => {
    const given = fold(stoppedAtImplement());
    const before = structuredClone(given);
    const next = fold([rewoundTo('implement')], given);
    assert.deepEqual(given, before);
    assert.equal(given.batches.get('b1')?.stops?.[0]?.resolution, undefined);
    assert.equal(next.batches.get('b1')?.stops?.[0]?.resolution?.command, 'rewind');
  });

  // Behaviour that stays: a cancel with no stop to resolve adds no stop and no resolution.
  it('keeps no stop for a batch that a person cancels while it brews', () => {
    const cancelled = eventBuilders['batch.cancelled']({
      batchId: 'b1',
      by: 'alice',
      via: 'dashboard',
      at,
    });
    assert.deepEqual(stopsOf([ordered(), cancelled]), stopsOf([ordered()]));
  });
});
