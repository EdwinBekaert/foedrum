// Which attempts get the note of a rewind (ADR 0470, amended by ADR 1638): the attempt the rewind
// scheduled and every later attempt of that step, until a later rewind. Pure: the events are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rewindNoteOf } from '../../src/brewers/attempt-plan.ts';
import { roundStartOf } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { attemptOf as attempt, batchOf, deadlineAt, rewoundTo } from '../helpers/rewind-events.ts';

const note = 'Handle the empty list first';

const noteAt = (events: readonly Event[], stepId: string, number: number) =>
  rewindNoteOf(batchOf(events), { batchId: '12-1', stepId, attempt: number })?.text;

/** Plan and implement ran once, and a person rewound to implement, which scheduled implement#2. */
const rewound = [
  ...attempt('plan', 1),
  ...attempt('implement', 1),
  rewoundTo('implement', note),
  eventBuilders['step.scheduled']({
    batchId: '12-1',
    stepId: 'implement',
    attempt: 2,
    deadlineAt,
  }),
];
const lost = { kind: 'failed', reason: 'deadline', retryable: true } as const;
/** The fields of implement#`number` as it starts or ends. */
const implementAt = (number: number) => ({
  at: '2026-10-15T12:00:00.000Z',
  batchId: '12-1',
  stepId: 'implement',
  attempt: number,
});

/** implement#2, the rewind's round, ended well. */
const rewoundAndEnded = [
  ...rewound,
  eventBuilders['step.started'](implementAt(2)),
  eventBuilders['step.finished']({
    ...implementAt(2),
    outcome: { kind: 'succeeded', output: null },
  }),
];
/** The route a failed check of green sends implement back by. */
const viaGreen = { from: 'green', why: 'failed' } as const;

describe('the attempts that get the note of a rewind (ADR 0470, ADR 1638)', () => {
  it('gives the attempt the rewind scheduled its note', () => {
    assert.equal(noteAt(rewound, 'implement', 2), note);
  });

  it('gives a fresh retry of that attempt the note, as it gets a route input (ADR 0325)', () => {
    const events = [
      ...rewound,
      eventBuilders['step.started'](implementAt(2)),
      eventBuilders['step.finished']({ ...implementAt(2), outcome: lost }),
      ...attempt('implement', 3, { retry: true }),
    ];
    assert.equal(noteAt(events, 'implement', 3), note);
  });

  it('gives a fresh answer of that attempt, and a retry of the answer, the note', () => {
    const events = [
      ...rewound,
      eventBuilders['step.started'](implementAt(2)),
      eventBuilders['step.finished']({ ...implementAt(2), outcome: lost }),
      ...attempt('implement', 3, { answered: true }),
      ...attempt('implement', 4, { retry: true }),
    ];
    assert.equal(noteAt(events, 'implement', 3), note);
    assert.equal(noteAt(events, 'implement', 4), note);
  });

  it('gives a later round of the step, a route to it, the note too (ADR 1638)', () => {
    const events = [...rewoundAndEnded, ...attempt('implement', 3, { route: viaGreen })];
    assert.equal(noteAt(events, 'implement', 3), note);
  });

  it('gives every later round of the step the note, however many rounds ran (ADR 1638)', () => {
    const events = [
      ...rewoundAndEnded,
      ...attempt('implement', 3, { route: viaGreen }),
      ...attempt('implement', 4, { route: viaGreen }),
      ...attempt('implement', 5, { route: viaGreen }),
    ];
    assert.equal(noteAt(events, 'implement', 4), note);
    assert.equal(noteAt(events, 'implement', 5), note);
  });

  it('gives a fresh retry and a fresh answer of a later round the note (ADR 1638)', () => {
    const events = [
      ...rewoundAndEnded,
      ...attempt('implement', 3, { route: viaGreen }, lost),
      ...attempt('implement', 4, { retry: true }, lost),
      ...attempt('implement', 5, { answered: true }),
    ];
    assert.equal(noteAt(events, 'implement', 4), note);
    assert.equal(noteAt(events, 'implement', 5), note);
  });

  it('gives a later round the note of a later rewind to the step, never the earlier one (ADR 1638)', () => {
    const again = 'Start from the order again';
    const events: Event[] = [
      ...rewoundAndEnded,
      ...attempt('implement', 3, { route: viaGreen }),
      rewoundTo('implement', again),
      ...attempt('implement', 4),
      ...attempt('implement', 5, { route: viaGreen }),
    ];
    assert.equal(noteAt(events, 'implement', 4), again);
    assert.equal(noteAt(events, 'implement', 5), again);
  });

  it('gives a later round no note once a later rewind to the step gave none: regression test', () => {
    const events: Event[] = [
      ...rewoundAndEnded,
      rewoundTo('implement'),
      ...attempt('implement', 3),
      ...attempt('implement', 4, { route: viaGreen }),
    ];
    assert.equal(noteAt(events, 'implement', 3), undefined);
    assert.equal(noteAt(events, 'implement', 4), undefined);
  });

  it('gives the step no note once a rewind went to another step, as it names the latest: regression test', () => {
    const events: Event[] = [
      ...rewoundAndEnded,
      rewoundTo('plan', 'Plan it again'),
      ...attempt('plan', 2),
      ...attempt('implement', 3, { route: viaGreen }),
    ];
    assert.equal(noteAt(events, 'implement', 3), undefined);
    assert.equal(noteAt(events, 'plan', 2), 'Plan it again');
  });

  it('gives a later round of the step the note, whatever a recipe choice resets (ADR 1638)', () => {
    const events: Event[] = [
      ...rewoundAndEnded,
      recipeChosenBy.label({
        batchId: '12-1',
        recipe: 'deep-brew',
        reason: 'a person chose it',
        source: 'label',
      }),
      ...attempt('implement', 3),
    ];
    assert.equal(noteAt(events, 'implement', 2), note);
    assert.equal(noteAt(events, 'implement', 3), note);
  });

  it('gives a step that ran the same number the rewind scheduled, no note', () => {
    const events = [...rewound, ...attempt('plan', 2)];
    assert.equal(noteAt(events, 'implement', 2), note);
    assert.equal(noteAt(events, 'plan', 2), undefined);
  });

  it('gives the attempt a later rewind with no note scheduled nothing, not the earlier note', () => {
    const events: Event[] = [
      ...rewoundAndEnded,
      rewoundTo('implement'),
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
