// Which attempts get the note of a rewind (ADR 0470): the round the rewind scheduled, a fresh retry
// or answer of it included (ADR 0325), and no other. Pure: the events are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rewindNoteOf } from '../../src/brewers/attempt-plan.ts';
import { fold, roundStartOf } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';

const deadlineAt = '2026-10-22T13:00:00.000Z';
const note = 'Handle the empty list first';

const ordered: Event[] = [
  { type: 'batch.ordered', batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt },
  { type: 'batch.recipe_chosen', batchId: '12-1', recipe: 'nip', reason: 'label', source: 'label' },
];

/** An attempt of `stepId` that ends as `outcome`, scheduled as a retry or an answer when it is. */
const attempt = (
  stepId: string,
  number: number,
  how: { retry?: true; answered?: true } = {},
  outcome: Extract<Event, { type: 'step.finished' }>['outcome'] = {
    kind: 'succeeded',
    output: null,
  },
): Event[] => {
  const ref = { batchId: '12-1', stepId, attempt: number };
  return [
    { type: 'step.scheduled', ...ref, deadlineAt, ...how },
    { type: 'step.started', ...ref },
    { type: 'step.finished', ...ref, outcome },
  ];
};

const rewoundTo = (stepId: string, withNote = true): Event => ({
  type: 'batch.rewound',
  batchId: '12-1',
  toStepId: stepId,
  by: 'octocat',
  via: 'terminal',
  shas: { 'acme/api': 'a'.repeat(40) },
  ...(withNote ? { note } : {}),
});

const batchOf = (events: readonly Event[]) => {
  const batch = fold([...ordered, ...events]).batches.get('12-1');
  assert.ok(batch !== undefined);
  return batch;
};

const noteAt = (events: readonly Event[], stepId: string, number: number) =>
  rewindNoteOf(batchOf(events), { batchId: '12-1', stepId, attempt: number })?.text;

/** Plan and implement ran once, and a person rewound to implement, which scheduled implement#2. */
const rewound = [
  ...attempt('plan', 1),
  ...attempt('implement', 1),
  rewoundTo('implement'),
  { type: 'step.scheduled', batchId: '12-1', stepId: 'implement', attempt: 2, deadlineAt } as Event,
];
const lost = { kind: 'failed', reason: 'deadline', retryable: true } as const;
const finished = (number: number): Event => ({
  type: 'step.finished',
  batchId: '12-1',
  stepId: 'implement',
  attempt: number,
  outcome: { kind: 'succeeded', output: null },
});
const started = (number: number): Event => ({
  type: 'step.started',
  batchId: '12-1',
  stepId: 'implement',
  attempt: number,
});

describe('the attempts that get the note of a rewind (ADR 0470)', () => {
  it('gives the attempt the rewind scheduled its note', () => {
    assert.equal(noteAt(rewound, 'implement', 2), note);
  });

  it('gives a fresh retry of that attempt the note, as it gets a route input (ADR 0325)', () => {
    const events = [
      ...rewound,
      started(2),
      { ...finished(2), outcome: lost },
      ...attempt('implement', 3, { retry: true }),
    ];
    assert.equal(noteAt(events, 'implement', 3), note);
  });

  it('gives a fresh answer of that attempt, and a retry of the answer, the note', () => {
    const events = [
      ...rewound,
      started(2),
      { ...finished(2), outcome: lost },
      ...attempt('implement', 3, { answered: true }),
      ...attempt('implement', 4, { retry: true }),
    ];
    assert.equal(noteAt(events, 'implement', 3), note);
    assert.equal(noteAt(events, 'implement', 4), note);
  });

  it('gives a later round of the step, a route to it, no note', () => {
    const events = [...rewound, started(2), finished(2), ...attempt('implement', 3)];
    assert.equal(noteAt(events, 'implement', 3), undefined);
  });

  it('keeps the note for the attempt the rewind scheduled, whatever a recipe choice resets', () => {
    const events: Event[] = [
      ...rewound,
      started(2),
      finished(2),
      {
        type: 'batch.recipe_chosen',
        batchId: '12-1',
        recipe: 'deep-brew',
        reason: 'a person chose it',
        source: 'label',
      },
      ...attempt('implement', 3),
    ];
    assert.equal(noteAt(events, 'implement', 2), note);
    assert.equal(noteAt(events, 'implement', 3), undefined);
  });

  it('gives a step that ran the same number the rewind scheduled, no note', () => {
    const events = [...rewound, ...attempt('plan', 2)];
    assert.equal(noteAt(events, 'implement', 2), note);
    assert.equal(noteAt(events, 'plan', 2), undefined);
  });

  it('gives the attempt a later rewind with no note scheduled nothing, not the earlier note', () => {
    const events: Event[] = [
      ...rewound,
      started(2),
      finished(2),
      rewoundTo('implement', false),
      ...attempt('implement', 3),
    ];
    assert.equal(noteAt(events, 'implement', 3), undefined);
  });
});

describe('roundStartOf (ADR 0117, ADR 0118)', () => {
  const step = (events: readonly Event[]) => {
    const found = batchOf(events).steps.get('implement');
    assert.ok(found !== undefined);
    return found;
  };

  it('is the attempt itself when it started its round', () => {
    assert.equal(roundStartOf(step([...attempt('implement', 1)]), 1), 1);
  });

  it('walks back over every retry and answer to the attempt that started the round', () => {
    const events = [
      ...attempt('implement', 1),
      ...attempt('implement', 2, { retry: true }),
      ...attempt('implement', 3, { answered: true }),
    ];
    assert.equal(roundStartOf(step(events), 3), 1);
  });
});
