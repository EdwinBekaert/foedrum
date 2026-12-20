// What a step's latest succeeded attempt left in the batch. It loads no brewer module, so the
// recipe loader can read a stored field with no ring of imports.

import { OutDocFields } from '../schemas/out-doc.ts';
import type { Attempt, Batch } from './fold.ts';

type SucceededAttempt = Extract<Attempt, { phase: 'finished' }> & {
  outcome: { kind: 'succeeded' };
};

/** The latest attempt of `stepId` in `batch` that succeeded. */
export const succeededIn = (batch: Batch, stepId: string): SucceededAttempt | undefined => {
  const attempts = [...(batch.steps.get(stepId)?.attempts.values() ?? [])].reverse();
  return attempts.find(
    (attempt): attempt is SucceededAttempt =>
      attempt.phase === 'finished' && attempt.outcome.kind === 'succeeded',
  );
};

/**
 * The `fields` the engine stored for the latest attempt of `step` that succeeded: the brewer's
 * values with each default filled in, which its out doc file may leave out. None when the output
 * has no fields.
 */
export const storedFieldsOf = (batch: Batch, step: string): Record<string, unknown> | undefined => {
  const read = OutDocFields.safeParse(succeededIn(batch, step)?.outcome.output);
  return read.success ? read.data.fields : undefined;
};
