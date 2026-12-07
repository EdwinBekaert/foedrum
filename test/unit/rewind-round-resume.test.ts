// The round a rewind scheduled, and the attempts a resume schedules in its place (ADR 0481):
// `inRewindRound` walks back over the mark a resume's attempt carries, and the
// decider marks only an attempt scheduled in place of one in that round.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold, inRewindRound } from '../../src/engine/fold.ts';
import { ORDER_CHANGED_QUESTION } from '../../src/engine/order-changes.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import {
  attemptOf as attempt,
  batchOf,
  deadlineAt,
  orderedEvents,
  rewoundTo,
} from '../helpers/rewind-events.ts';

/** The fields of the schedule of implement#`number`. */
const implementAt = (number: number) => ({
  batchId: '12-1',
  stepId: 'implement',
  attempt: number,
  deadlineAt,
});

const inRound = (events: readonly Event[], number: number, stepId = 'implement') =>
  inRewindRound(batchOf(events), stepId, number);

describe('inRewindRound (ADR 0481)', () => {
  /** Implement ran once, and a person rewound to it, which scheduled implement#2. */
  const rewound = [
    ...attempt('implement', 1),
    rewoundTo('implement', 'redo it'),
    eventBuilders['step.scheduled'](implementAt(2)),
  ];

  it('walks back over the attempts a resume scheduled, and a retry of one, to the rewind', () => {
    const events = [
      ...rewound,
      eventBuilders['step.scheduled']({ ...implementAt(3), rewound: true }),
      eventBuilders['step.scheduled']({ ...implementAt(4), retry: true }),
    ];
    assert.equal(inRound(events, 3), true);
    assert.equal(inRound(events, 4), true);
  });

  it('puts an attempt no resume marked in a round of its own', () => {
    assert.equal(inRound([...rewound, eventBuilders['step.scheduled'](implementAt(3))], 3), false);
  });

  it('puts the marked attempts of a rewind before the latest in no round of it', () => {
    const events = [
      ...rewound,
      eventBuilders['step.scheduled']({ ...implementAt(3), rewound: true }),
      rewoundTo('implement', 'again'),
      eventBuilders['step.scheduled'](implementAt(4)),
    ];
    assert.equal(inRound(events, 3), false);
    assert.equal(inRound(events, 4), true);
  });

  it('puts a step the rewind did not go to in no round of it', () => {
    assert.equal(inRound([...rewound, ...attempt('plan', 1)], 1, 'plan'), false);
  });

  it('puts a step the batch never scheduled in no round', () => {
    assert.equal(inRound(rewound, 1, 'tasting'), false);
  });
});

const context: Context = {
  now: new Date('2026-10-15T12:00:00.000Z'),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    nip: fakeRecipe({ steps: ['plan', 'implement'] }),
    flight: fakeRecipe({
      steps: ['implement', 'tasting', 'polish'],
      groups: { tasting: ['correctness', 'security'] },
    }),
  }),
};
const by = { by: 'octocat', via: 'terminal' } as const;

/** What `command` adds to `events` of the batch 12-1 under `recipe`; it must be accepted. */
const decided = (recipe: string, events: readonly Event[], command: Command): Event[] => {
  const base = fold([
    ...orderedEvents.slice(0, 1),
    recipeChosenBy.label({ batchId: '12-1', recipe, reason: 'label', source: 'label' }),
    ...events,
  ]);
  const decision = decide(base, command, context);
  assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
  return [...events, ...decision.events];
};

describe('a continue of an attempt outside the rewind round (ADR 0481)', () => {
  it('schedules the attempt with no mark when a route scheduled the attempt before it', () => {
    // implement#2 is the rewind's round; implement#3, which a route scheduled, is a round of its own.
    const parked = decided(
      'nip',
      [
        ...attempt('plan', 1),
        ...attempt('implement', 1),
        rewoundTo('implement', 'redo it'),
        ...attempt('implement', 2),
        eventBuilders['step.scheduled'](implementAt(3)),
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
    );
    const events = decided('nip', parked, {
      kind: 'answer',
      batchId: '12-1',
      ...by,
      answers: [{ q: ORDER_CHANGED_QUESTION, answer: 'continue' }],
    });
    const continued = events.filter(
      (event) => event.type === 'step.scheduled' && event.attempt === 4,
    );
    assert.equal(continued.length, 1);
    assert.equal(
      events.some((event) => event.type === 'step.scheduled' && event.rewound === true),
      false,
    );
  });
});

describe('a resume of a sibling whose own step never ran (ADR 0481)', () => {
  const question = {
    q: 'Is it shared?',
    options: ['yes', 'no'],
    recommended: 'yes',
    whyBlocking: 'x',
  };
  const ref = { batchId: '12-1', stepId: 'correctness', attempt: 1 };

  it('schedules it with no mark, and the child that asked with none either', () => {
    const asked = decided(
      'flight',
      [
        ...attempt('implement', 1),
        eventBuilders['step.scheduled']({ ...ref, deadlineAt }),
        eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
      ],
      { kind: 'finish', ...ref, ending: { kind: 'needs_input', questions: [question] } },
    );
    const events = decided('flight', asked, {
      kind: 'answer',
      batchId: '12-1',
      ...by,
      answers: [{ q: question.q, answer: 'yes' }],
    });
    const security = events.filter(
      (event) => event.type === 'step.scheduled' && event.stepId === 'security',
    );
    assert.equal(security.length, 1);
    assert.equal(
      events.some((event) => event.type === 'step.scheduled' && event.rewound === true),
      false,
    );
  });
});
