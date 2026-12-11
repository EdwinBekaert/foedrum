// The infection verdict out doc (ADR 1730): the check of a bug report that says it does not stand,
// with its verdict and the evidence that shows it, or says it looks like a real bug.

import { OutDocFrontmatter as Contract, lineOf, type ReadOutDoc } from './out-doc.ts';
import { BrewerQuestion, InfectionVerdict } from './step-outcome.ts';
import { z } from './zod.ts';

/** The name of an infection verdict's out doc schema (`output.schema`). */
export const INFECTION_VERDICT = 'infectionVerdict';

/** The most lines of evidence a verdict gives, and the longest one. */
export const MOST_EVIDENCE = 10;
export const MAX_EVIDENCE_LINE = 300;

/** The two answers a person gives at a verdict, which the question's options are. */
export const VERDICT_ANSWERS = ['close', 'brew'] as const;

// The contract's needs_input with the verdict and the evidence beside its questions, whose count
// the check below holds to one in its own words, then its done, blocked and failed.
const [done, asking, blocked, failed] = Contract.options;
const Stopped = z.strictObject({
  ...asking.shape,
  questions: z.array(BrewerQuestion),
  verdict: InfectionVerdict,
  evidence: z.array(lineOf(MAX_EVIDENCE_LINE)).min(1).max(MOST_EVIDENCE),
});
const Checked = z.discriminatedUnion('status', [done, Stopped, blocked, failed]);

/**
 * The out doc of a step that chooses a verdict: `done` when the report looks like a real bug, or
 * `needs_input` with one question, close or brew, the verdict and its evidence, which the engine
 * keeps on the question; or `blocked` or `failed` as for any brewer.
 */
export const infectionVerdictOutDoc = (): z.ZodType<ReadOutDoc> =>
  Checked.superRefine((doc, ctx) => {
    if (doc.status !== 'needs_input') return;
    if (doc.questions.length !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'Must ask exactly one question: close the report or brew it anyway',
        path: ['questions'],
      });
    }
    for (const [at, { options }] of doc.questions.entries()) {
      for (const [n, option] of options.entries()) {
        if (VERDICT_ANSWERS.some((answer) => answer === option)) continue;
        ctx.addIssue({
          code: 'custom',
          message: `Must be close or brew: it has no ${option}`,
          path: ['questions', at, 'options', n],
        });
      }
      if (options.length !== VERDICT_ANSWERS.length || new Set(options).size !== options.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'Must offer close and brew, each once',
          path: ['questions', at, 'options'],
        });
      }
    }
  }).transform((doc): ReadOutDoc => {
    if (doc.status !== 'needs_input') return doc;
    const { verdict, evidence, questions, ...rest } = doc;
    return {
      ...rest,
      questions: questions.map((question) => ({ ...question, verdict, evidence })),
    };
  });
