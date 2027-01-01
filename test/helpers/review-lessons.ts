// The events of a batch whose review recorded problems a person gave a lasting outcome, for the
// tests of what `repitch` takes from them.

import assert from 'node:assert/strict';
import { Event } from '../../src/schemas/events.ts';
import { eventBuilders, problemDecidedEvent, recipeChosenBy } from './events.ts';
import { reviewProblem } from './review-verdict.ts';

/** `events`, each one the log takes. */
const taken = (events: Event[]): Event[] => {
  for (const event of events) {
    assert.ok(Event.safeParse(event).success, `the log takes no ${event.type}`);
  }
  return events;
};

/**
 * One more review of batch `12-1`, its `review`th, that recorded `problems` and ended done: of
 * `pullRequest` when given, and with `answers` to the problems of the reviews before it.
 */
export const oneReview = (
  problems: ReturnType<typeof reviewProblem>[],
  {
    review = 1,
    pullRequest,
    answers,
  }: {
    review?: number;
    pullRequest?: string;
    answers?: { number: number; answer: 'solved' | 'still there'; evidence: string }[];
  } = {},
): Event[] => {
  const batchId = '12-1';
  return taken([
    eventBuilders['pull_request.review_asked']({
      batchId,
      ...(pullRequest === undefined ? {} : { pullRequest }),
    }),
    eventBuilders['pull_request.review_started']({ batchId, review }),
    eventBuilders['pull_request.review_ended']({
      batchId,
      review,
      end: {
        kind: 'done',
        changed: ['src/price.js'],
        read: [],
        items: [],
        files: [],
        runs: [],
        problems,
        notDone: [],
        rules: [],
        ...(answers === undefined ? {} : { answers }),
      },
    }),
  ]);
};

/** Batch `12-1` whose review of its pull request recorded `problems` and ended done. */
export const reviewedBatch = (
  problems: ReturnType<typeof reviewProblem>[],
  at = '2026-10-15T12:00:00.000Z',
): Event[] => {
  const batchId = '12-1';
  return taken([
    eventBuilders['batch.ordered']({ batchId, order: { issue: 12 }, routeBy: at }),
    recipeChosenBy.label({ batchId, recipe: 'stout', reason: 'label' }),
    ...oneReview(problems),
  ]);
};

/**
 * Batch `12-1` whose review recorded `count` problems, each left for good with the reason `why <n>`:
 * problem `n` is its lesson `n`. With `at`, the outcomes are recorded then.
 */
export const reviewedWithLessons = (count: number, at = '2026-10-15T12:00:00.000Z'): Event[] => {
  const numbers = Array.from({ length: count }, (_, n) => n + 1);
  const problems = numbers.map((number) =>
    reviewProblem({ number, line: number * 10, what: `wrong case ${number}` }),
  );
  return taken([
    ...reviewedBatch(problems, at),
    ...numbers.map((number) =>
      problemDecidedEvent({ batchId: '12-1', number, why: `why ${number}`, always: true, at }),
    ),
  ]);
};
