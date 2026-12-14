// The attempt a resume schedules in place of the one a rewind scheduled keeps the rewind's note
// (ADR 0481): a continue after the issue changed, and the retry or answer of a
// sibling in a parallel group. The decider runs on the folded events and the note is read from the
// batch they fold to, so each test holds however the new attempt is marked as the rewind's round.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rewindNoteOf } from '../../src/brewers/attempt-notes.ts';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { ORDER_CHANGED_QUESTION } from '../../src/engine/order-changes.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { attemptOf as attempt, deadlineAt, rewoundTo } from '../helpers/rewind-events.ts';

const note = 'Keep the fix, redo only the tests';
const by = { by: 'octocat', via: 'terminal' } as const;

const context: Context = {
  now: new Date('2026-10-15T12:00:00.000Z'),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    nip: fakeRecipe({ steps: ['plan', 'implement'] }),
    // Two lenses side by side after implement.
    flight: fakeRecipe({
      steps: ['implement', 'tasting', 'polish'],
      groups: { tasting: ['correctness', 'security'] },
    }),
  }),
};

/** The batch 12-1, ordered and given `recipe`, with `events` after. */
const eventsOf = (recipe: string, events: readonly Event[]): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 }, routeBy: deadlineAt }),
  recipeChosenBy.label({ batchId: '12-1', recipe, reason: 'label', source: 'label' }),
  ...events,
];

/** What `command` adds to `events` of the batch 12-1 under `recipe`; it must be accepted. */
const decided = (recipe: string, events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold(eventsOf(recipe, events)), command, context);
  assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
  return [...events, ...decision.events];
};

/** The note the attempt `number` of `stepId` is given, which the events must have scheduled. */
const noteAt = (recipe: string, events: readonly Event[], stepId: string, number: number) => {
  const batch = fold(eventsOf(recipe, events)).batches.get('12-1');
  assert.ok(batch !== undefined);
  assert.ok(batch.steps.get(stepId)?.attempts.has(number), `${stepId}#${number} was not scheduled`);
  return rewindNoteOf(batch, { batchId: '12-1', stepId, attempt: number })?.text;
};

/** The fields of attempt `number` of `stepId` in the batch 12-1. */
const ref = (stepId: string, number: number) => ({ batchId: '12-1', stepId, attempt: number });
const at = '2026-10-15T12:00:00.000Z';

describe('a continue after the issue changed, before the rewound step started (ADR 0481)', () => {
  /** Implement ran, and a person rewound to it, which scheduled implement#2. */
  const rewound = (text?: string): Event[] => [
    ...attempt('plan', 1),
    ...attempt('implement', 1),
    rewoundTo('implement', text),
    eventBuilders['step.scheduled']({ ...ref('implement', 2), deadlineAt }),
  ];
  /** The issue changed before implement#2 started, so the batch is Stuck and asks. */
  const parked = (events: Event[]): Event[] =>
    decided('nip', events, {
      kind: 'order_changed',
      batchId: '12-1',
      stepId: 'implement',
      attempt: 2,
      changes: [{ what: 'body', by: 'stranger', at: '2026-10-15T11:00:00Z' }],
      more: 0,
      upTo: '2026-10-15T11:00:00Z',
    });
  const continued = (events: Event[]): Event[] =>
    decided('nip', events, {
      kind: 'answer',
      batchId: '12-1',
      ...by,
      answers: [{ q: ORDER_CHANGED_QUESTION, answer: 'continue' }],
    });

  it('gives the attempt the continue schedules the note of the rewind', () => {
    const events = continued(parked(rewound(note)));
    assert.equal(noteAt('nip', events, 'implement', 3), note);
  });

  it('gives the attempt the continue schedules nothing when the rewind had no note: regression test', () => {
    const events = continued(parked(rewound()));
    assert.equal(noteAt('nip', events, 'implement', 3), undefined);
  });

  it('gives a later round of the step, a route to it, the note too after the continue (ADR 1638)', () => {
    const finished = eventBuilders['step.finished']({
      at: '2026-10-15T12:00:00.000Z',
      batchId: '12-1',
      stepId: 'implement',
      attempt: 3,
      outcome: { kind: 'succeeded', output: null },
    });
    const events = [
      ...continued(parked(rewound(note))),
      eventBuilders['step.started']({ ...ref('implement', 3), at }),
      finished,
      eventBuilders['step.scheduled']({ ...ref('implement', 4), deadlineAt }),
    ];
    assert.equal(noteAt('nip', events, 'implement', 3), note);
    assert.equal(noteAt('nip', events, 'implement', 4), note);
  });

  it('gives the attempt a continue schedules in a later round of the step the note too (ADR 1638)', () => {
    // implement#2 is the rewind's round; implement#3, which a route scheduled, is a round of its
    // own, and the issue changed before it started.
    const events = continued(
      decided(
        'nip',
        [
          ...attempt('plan', 1),
          ...attempt('implement', 1),
          rewoundTo('implement', note),
          ...attempt('implement', 2),
          eventBuilders['step.scheduled']({
            ...ref('implement', 3),
            deadlineAt,
            route: { from: 'green', why: 'failed' },
          }),
        ],
        {
          kind: 'order_changed',
          batchId: '12-1',
          stepId: 'implement',
          attempt: 3,
          changes: [{ what: 'body', by: 'stranger', at: '2026-10-15T11:00:00Z' }],
          more: 0,
          upTo: '2026-10-15T11:00:00Z',
        },
      ),
    );
    assert.equal(noteAt('nip', events, 'implement', 3), note);
    assert.equal(noteAt('nip', events, 'implement', 4), note);
  });
});

describe('a retry or an answer of a sibling in a parallel group (ADR 0481)', () => {
  const question = {
    q: 'Is the cache shared?',
    options: ['yes', 'no'],
    recommended: 'yes',
    whyBlocking: 'scope',
  };

  /**
   * Both lenses ran once, and a person rewound to correctness, which runs the group again: both
   * children are scheduled and started, and security asks a question, which makes the batch Stuck.
   */
  const stuck = (): Event[] =>
    decided(
      'flight',
      [
        ...attempt('implement', 1),
        ...attempt('correctness', 1),
        ...attempt('security', 1),
        rewoundTo('correctness', note),
        eventBuilders['step.scheduled']({ ...ref('correctness', 2), deadlineAt }),
        eventBuilders['step.scheduled']({ ...ref('security', 2), deadlineAt }),
        eventBuilders['step.started']({ ...ref('correctness', 2), at }),
        eventBuilders['step.started']({ ...ref('security', 2), at }),
      ],
      {
        kind: 'finish',
        batchId: '12-1',
        stepId: 'security',
        attempt: 2,
        ending: { kind: 'needs_input', questions: [question] },
      },
    );

  it('gives the rewound child a retry of its sibling schedules again the note of the rewind', () => {
    const events = decided('flight', stuck(), { kind: 'retry', batchId: '12-1', ...by });
    assert.equal(noteAt('flight', events, 'correctness', 3), note);
  });

  it('gives the rewound child an answer of its sibling schedules again the note of the rewind', () => {
    const answers = [{ q: question.q, answer: 'yes' }];
    const events = decided('flight', stuck(), { kind: 'answer', batchId: '12-1', ...by, answers });
    assert.equal(noteAt('flight', events, 'correctness', 3), note);
  });

  it('gives the sibling that asked, retried, no note, as the rewind did not go to it: regression test', () => {
    const events = decided('flight', stuck(), { kind: 'retry', batchId: '12-1', ...by });
    assert.equal(noteAt('flight', events, 'security', 3), undefined);
  });
});
