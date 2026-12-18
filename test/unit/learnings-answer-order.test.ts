// The learnings input cuts at the list a person answered last, not at the list whose batch the
// store holds last: two lists wait together, the later batch's is answered first.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import { learningsInput } from '../../src/engine/learnings.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { proposalOf } from '../helpers/learning-store.ts';

const at = '2026-10-15T12:00:00.000Z';
const question = learningQuestion([
  proposalOf('poll-needs-a-deadline', 'A poll names its deadline', [
    { batch: '1-1', step: 'taste', attempt: 1 },
  ]),
]);

/**
 * Batch `batchId` of the learning recipe, asking its list at `when`: stuck on the question, no answer
 * yet.
 */
const asking = (batchId: string, issue: number, when = at): Event[] => {
  const ref = { batchId, stepId: 'crop', attempt: 1 };
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: at }),
    recipeChosenBy.label({ batchId, recipe: 'learn', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({ ...ref, at: when }),
    eventBuilders['step.finished']({
      ...ref,
      at: when,
      outcome: { kind: 'needs_input', questions: [question] },
    }),
    eventBuilders['batch.stuck']({
      batchId,
      reason: { kind: 'needs_input', stepId: 'crop', questions: [question] },
      options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
      remindAt: at,
      at,
    }),
  ];
};

/** The answer of batch `batchId` to its list, accepting `accepted`. */
const answering = (batchId: string, answer: string, accepted: number[]): Event[] => [
  eventBuilders['input.received']({
    batchId,
    stepId: 'crop',
    answers: [{ q: question.q, answer }],
  }),
  eventBuilders['batch.resumed']({ batchId, action: 'answer', accepted }),
];

describe('learningsInput: the last answered list', () => {
  it('cuts at the list answered last, though a list whose batch the store holds later was answered before it', () => {
    const state = fold([
      ...asking('908-2', 908),
      ...asking('909-2', 909),
      ...answering('909-2', '1', [1]),
      // A batch ordered between the two answers: the first list's answer comes after the store grew.
      ...asking('910-2', 910),
      ...answering('908-2', 'none', []),
    ]);
    const { text } = learningsInput(state, []);
    assert.match(text, /908-2 list crop accepted: none/);
    assert.match(text, /909-2 list crop accepted: 1/);
  });

  it('cuts at the list whose batch the store holds first when two lists were answered with no batch ordered between the answers', () => {
    const handedOver = (batchId: string, issue: number, lesson: string): Event[] => {
      const ref = { batchId, stepId: 'gauge', attempt: 1 };
      return [
        eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: at }),
        recipeChosenBy.label({ batchId, recipe: 'pint', reason: 'label' }),
        eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
        eventBuilders['step.started']({ ...ref, at }),
        eventBuilders['step.finished']({ ...ref, at, handover: [lesson] }),
      ];
    };
    // Both answers find four batches in the store: the two lists tie on when they were answered, and
    // the one answered last is the list of the earlier batch.
    const state = fold([
      ...handedOver('1-1', 1, 'Said before both lists'),
      ...asking('908-2', 908),
      ...handedOver('3-1', 3, 'Said between the two lists'),
      ...asking('909-2', 909),
      ...answering('909-2', '1', [1]),
      ...answering('908-2', 'none', []),
    ]);
    const { text } = learningsInput(state, []);
    assert.match(text, /908-2 list crop accepted: none/);
    assert.match(text, /Said between the two lists/);
    assert.match(text, /909-2 list crop accepted: 1/);
    assert.doesNotMatch(text, /Said before both lists/);
  });
});

describe('learningsInput: what a batch before the list handed over after its Cropper started', () => {
  /** One attempt of `stepId` in `batchId`, finished at `when` with `lesson`. */
  const handing = (batchId: string, n: number, when: string, lesson: string): Event[] => {
    const ref = { batchId, stepId: 'gauge', attempt: n };
    return [
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
      eventBuilders['step.started']({ ...ref, at: when }),
      eventBuilders['step.finished']({ ...ref, at: when, handover: [lesson] }),
    ];
  };
  const ordered = (batchId: string, issue: number): Event[] => [
    eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: at }),
    recipeChosenBy.label({ batchId, recipe: 'pint', reason: 'label' }),
  ];
  const later = '2026-10-15T14:00:00.000Z';

  it('keeps a line a batch ordered before the list handed over after the list’s Cropper started, and leaves out the one it handed over before', () => {
    const { text } = learningsInput(
      fold([
        ...ordered('1-1', 1),
        ...handing('1-1', 1, at, 'Said before the Cropper started'),
        ...asking('908-2', 908),
        ...handing('1-1', 2, later, 'Said after the Cropper started'),
        ...answering('908-2', '1', [1]),
      ]),
      [],
    );
    assert.match(text, /1-1 gauge#2 handover: Said after the Cropper started/);
    assert.doesNotMatch(text, /Said before the Cropper started/);
  });

  it('cuts at the list whose Cropper finished asking by `until`, not at one answered after it, as a rebuild reads the state', () => {
    const state = fold([
      ...ordered('1-1', 1),
      ...handing('1-1', 1, at, 'Said before both lists'),
      ...asking('908-2', 908),
      ...answering('908-2', 'none', []),
      ...ordered('3-1', 3),
      ...handing('3-1', 1, '2026-10-15T12:10:00.000Z', 'Said between the two lists'),
      ...asking('909-2', 909, later),
      ...answering('909-2', '1', [1]),
    ]);
    const now = learningsInput(state, []).text;
    assert.doesNotMatch(now, /Said between the two lists/);
    assert.match(now, /909-2 list crop accepted: 1/);
    const then = learningsInput(state, [], Date.parse('2026-10-15T12:30:00.000Z')).text;
    assert.match(then, /Said between the two lists/);
    assert.match(then, /908-2 list crop accepted: none/);
    assert.doesNotMatch(then, /Said before both lists/);
  });

  it('cuts at no list whose Cropper never finished asking: its attempt only started', () => {
    const ref = { batchId: '908-2', stepId: 'crop', attempt: 1 };
    const state = fold([
      ...ordered('1-1', 1),
      ...handing('1-1', 1, at, 'Said before the list'),
      ...ordered('908-2', 908),
      eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
      eventBuilders['step.started']({ ...ref, at }),
      eventBuilders['batch.stuck']({
        batchId: '908-2',
        reason: { kind: 'needs_input', stepId: 'crop', questions: [question] },
        options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
        remindAt: at,
        at,
      }),
      ...answering('908-2', '1', [1]),
    ]);
    const { text } = learningsInput(state, []);
    assert.match(text, /Said before the list/);
    assert.match(text, /908-2 list crop accepted: 1/);
  });
});
