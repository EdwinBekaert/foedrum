// The events of a batch whose person answered a learning list, for the tests of what the answer
// writes: the list is the cropper's question, and the answer accepts proposals by number.

import { learningQuestion } from '../../src/engine/learning-list.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import { eventBuilders, recipeChosenBy } from './events.ts';

const at = '2026-10-15T12:00:00.000Z';

/** The batch `batchId` of issue `issue`, ordered and routed to repitch. */
export const repitchOrdered = (batchId: string, issue: number): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue }, routeBy: at }),
  recipeChosenBy.label({ batchId, recipe: 'repitch', reason: 'label' }),
];

/**
 * Attempt `attempt` of the batch's `crop` step, which asked for `proposals` and was answered with
 * the numbers `accepted`.
 */
export const answeredList = (
  batchId: string,
  attempt: number,
  proposals: readonly LearningProposal[],
  accepted: readonly number[],
): Event[] => {
  const ref = { batchId, stepId: 'crop', attempt };
  const question = learningQuestion(proposals);
  return [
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
    eventBuilders['input.received']({
      batchId,
      stepId: 'crop',
      answers: [{ q: question.q, answer: accepted.join(',') }],
    }),
    eventBuilders['batch.resumed']({ batchId, action: 'answer', accepted: [...accepted] }),
  ];
};
