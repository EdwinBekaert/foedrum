// The infection verdict out doc (ADR 1730): the check of a bug report that says it does not stand,
// with its verdict and the evidence that shows it, or says it looks like a real bug.

import type { ReadOutDoc } from './out-doc.ts';
import type { z } from './zod.ts';

/** The name of an infection verdict's out doc schema (`output.schema`). */
export const INFECTION_VERDICT = 'infectionVerdict';

/**
 * The out doc of a step that chooses a verdict: `done` when the report looks like a real bug, or
 * `needs_input` with one question, close or brew, the verdict and its evidence.
 */
export const infectionVerdictOutDoc = (): z.ZodType<ReadOutDoc> => {
  throw new Error('not implemented');
};
