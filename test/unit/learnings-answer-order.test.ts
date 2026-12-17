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

/** Batch `batchId` of the learning recipe, asking its list: stuck on the question, no answer yet. */
const asking = (batchId: string, issue: number): Event[] => {
  const ref = { batchId, stepId: 'crop', attempt: 1 };
  return [
    eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: at }),
    recipeChosenBy.label({ batchId, recipe: 'learn', reason: 'label' }),
    eventBuilders['step.scheduled']({ ...ref, deadlineAt: at }),
    eventBuilders['step.started']({ ...ref, at }),
    eventBuilders['step.finished']({
      ...ref,
      at,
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
