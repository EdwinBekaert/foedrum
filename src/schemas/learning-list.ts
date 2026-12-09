// The learning list out doc (ADR 0908a): the proposals of a step that chooses proposals, each a
// rule or a guidance change a person accepts by its number. Built per step from the names of the
// recipes the Brewery has, as a recipe choice's is from the recipes it may offer.

import { learningQuestion, leftOutLine, type ProposalCheck } from '../engine/learning-list.ts';
import { PathSafeId } from './ids.ts';
import { ProposalSources } from './lesson.ts';
import { lineOf, OutDocFrontmatter, type ReadOutDoc } from './out-doc.ts';
import { NonEmpty } from './step-outcome.ts';
import { z } from './zod.ts';

/** The name of a learning list's out doc schema (`output.schema`). */
export const LEARNING_LIST = 'learningList';

/** The longest `text` and `scope` of a proposal, each one line. */
export const MAX_PROPOSAL_LINE = 300;

/** The most proposals one list holds: a person reads each before answering. */
export const MOST_PROPOSALS = 20;

/** One proposal of a learning list, as its cropper writes it. */
const Proposal = z.strictObject({
  // One path segment: a file is named by it.
  id: PathSafeId,
  kind: z.enum(['rule', 'guidance']),
  text: lineOf(MAX_PROPOSAL_LINE),
  scope: lineOf(MAX_PROPOSAL_LINE),
  // Checked against the Brewery's recipes by `learningListOutDocOf`.
  recipe: NonEmpty,
  sources: ProposalSources,
});
export type LearningProposal = z.infer<typeof Proposal>;

// The contract's needs_input without the questions the engine builds, then its blocked and failed.
const [, listing, blocked, failed] = OutDocFrontmatter.options;
const { questions: _, ...listingFields } = listing.shape;
const Listed = z.discriminatedUnion('status', [
  z.strictObject({
    ...listingFields,
    proposals: z.array(Proposal).min(1).max(MOST_PROPOSALS),
  }),
  blocked,
  failed,
]);

/**
 * The out doc of a step that chooses proposals, among `recipes`: `needs_input` with the proposals,
 * and no questions of its own, since the engine builds the question from them; or `blocked` or
 * `failed` as for any brewer. It reads as the contract's `needs_input` with that question, of the
 * proposals `check` keeps (all of them without one), or as `done` when it keeps none (ADR 0908e).
 */
export const learningListOutDocOf = (
  recipes: readonly string[],
  _repositories: readonly string[],
  check?: (proposals: readonly LearningProposal[]) => ProposalCheck,
): z.ZodType<ReadOutDoc> =>
  Listed.superRefine((doc, ctx) => {
    if (doc.status !== 'needs_input') return;
    doc.proposals.forEach(({ recipe }, at) => {
      if (recipes.includes(recipe)) return;
      ctx.addIssue({
        code: 'custom',
        message: `Must be a recipe the Brewery has (${recipes.join(', ')}): it has no ${recipe}`,
        path: ['proposals', at, 'recipe'],
      });
    });
  }).transform((doc): ReadOutDoc => {
    if (doc.status !== 'needs_input') return doc;
    const { proposals, ...rest } = doc;
    const { kept, refused, store } = check?.(proposals) ?? { kept: proposals, refused: [] };
    if (kept.length === 0) {
      const { assumptions, dispositions } = rest;
      return {
        status: 'done',
        summary: leftOutLine(refused, proposals.length),
        assumptions,
        ...(dispositions === undefined ? {} : { dispositions }),
      };
    }
    return { ...rest, questions: [learningQuestion(kept, refused, store)] };
  });
