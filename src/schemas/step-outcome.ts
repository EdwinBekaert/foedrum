// Step outcome, the single contract every step ends with (docs/design/engine/step-outcome.md).

import { PathSafeId } from './ids.ts';
import { Lesson } from './lesson.ts';
import { z } from './zod.ts';

export const NonEmpty = z.string().regex(/\S/, 'Must not be empty');

const asked = {
  q: NonEmpty,
  options: z.array(NonEmpty).min(2),
  recommended: NonEmpty,
  whyBlocking: NonEmpty,
};
const recommendedIsAnOption = (question: { options: string[]; recommended: string }) =>
  question.options.includes(question.recommended);
const recommendedIsAnOptionIssue = { message: 'Must be one of the options', path: ['recommended'] };

/** A question a brewer cannot answer itself: options, a recommendation, why it blocks. */
export const BrewerQuestion = z
  .strictObject(asked)
  .refine(recommendedIsAnOption, recommendedIsAnOptionIssue);

/** A question as the store keeps it: a brewer's, and for a learning list the lessons the engine adds. */
export const Question = z
  .strictObject({
    ...asked,
    // Only a learning list's question holds them: one per option but the last, in its order.
    lessons: z.array(Lesson).exactOptional(),
    // Only a learning list's question holds it: each rule among its proposals, with the recipe it is
    // for, which the prove step of its step reads (ADR 1192e).
    rules: z.array(z.strictObject({ id: PathSafeId, recipe: NonEmpty })).exactOptional(),
  })
  .refine(recommendedIsAnOption, recommendedIsAnOptionIssue);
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
