// The events of a batch whose step asked questions and a person answered them, for tests of the
// decisions the batch keeps. Batch 12-1.

import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';
import { attemptOf, deadlineAt } from './rewind-events.ts';

const at = '2026-10-15T12:00:00.000Z';

/** A question a brewer asked, with why it blocked. */
export interface Asked {
  q: string;
  options: string[];
  recommended: string;
  whyBlocking: string;
}

/** A question about how the poll gets its cache key. */
export const cache: Asked = {
  q: 'How does the cache key reach the poll?',
  options: ['direct', 'indirect'],
  recommended: 'direct',
  whyBlocking: 'the plan names two ways and the code supports one',
};

/** A question about where the poll result is kept. */
export const store: Asked = {
  q: 'Which store keeps the poll result?',
  options: ['memory', 'disk'],
  recommended: 'memory',
  whyBlocking: 'the plan does not say',
};

/** The step `stepId` ran as attempt `attempt` and asked `questions`: the batch is Stuck on them. */
export const asking = (stepId: string, attempt: number, questions: readonly Asked[]): Event[] => [
  ...attemptOf(stepId, attempt),
  eventBuilders['batch.stuck']({
    batchId: '12-1',
    reason: { kind: 'needs_input', stepId, questions: questions.map((each) => ({ ...each })) },
    options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
    remindAt: deadlineAt,
    at,
  }),
];

/** What a person typed to answer the questions of `stepId`: `answers` at once, and maybe a note. */
export const answering = (
  stepId: string,
  answers: readonly { q: string; answer: string }[],
  typed: { by?: string; via?: 'terminal' | 'comment' | 'plugin'; note?: string } = {},
): Event[] => {
  const { by = 'octocat', via = 'terminal', note } = typed;
  return [
    eventBuilders['input.received']({
      batchId: '12-1',
      stepId,
      by,
      via,
      answers: answers.map((each) => ({ ...each })),
    }),
    eventBuilders['batch.resumed']({
      batchId: '12-1',
      by,
      via,
      action: 'answer',
      ...(note === undefined ? {} : { note }),
    }),
  ];
};
