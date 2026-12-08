// Step outcome, the single contract every step ends with (docs/design/engine/step-outcome.md).

import { Lesson } from './lesson.ts';
import { z } from './zod.ts';

export const NonEmpty = z.string().regex(/\S/, 'Must not be empty');

/** A question a brewer cannot answer itself: options, a recommendation, why it blocks. */
export const Question = z
  .strictObject({
    q: NonEmpty,
    options: z.array(NonEmpty).min(2),
    recommended: NonEmpty,
    whyBlocking: NonEmpty,
    // Only a learning list's question holds them: one per option but the last, in its order.
    lessons: z.array(Lesson).exactOptional(),
  })
  .refine((question) => question.options.includes(question.recommended), {
    message: 'Must be one of the options',
    path: ['recommended'],
  });
export type Question = z.infer<typeof Question>;

export const StepOutcome = z.discriminatedUnion('kind', [
  // JSON, because outcomes are stored in the event log.
  z.strictObject({ kind: z.literal('succeeded'), output: z.json() }),
  z.strictObject({
    kind: z.literal('failed'),
    retryable: z.boolean(),
    reason: NonEmpty,
    // Claude stopped the run at its --max-turns, and its retry resumes its session.
    overran: z.literal('turns').optional(),
    // The run's commits hold what the push's secret scan would refuse: its retry is told why.
    secrets: z.literal(true).optional(),
    // A check was killed at the step's deadline: its retry runs on the same tree, and once its
    // attempts are used up the batch is Stuck, never sent along `onFail`.
    timedOut: z.literal(true).optional(),
  }),
  z.strictObject({ kind: z.literal('needs_input'), questions: z.array(Question).min(1) }),
  z.strictObject({ kind: z.literal('cancelled') }),
]);
export type StepOutcome = z.infer<typeof StepOutcome>;
