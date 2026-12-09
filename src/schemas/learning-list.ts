// The learning list out doc (ADR 0908a): the proposals of a step that chooses proposals, each a
// rule, a guidance change or a curation of the rules (ADR 1189) a person accepts by its number.
// Built per step from the names of the recipes the Brewery has, as a recipe choice's is from the
// recipes it may offer.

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

/** The most rules one curation names. */
export const MOST_CURATION_RULES = 20;

const proposalLines = {
  // One path segment: a file is named by it.
  id: PathSafeId,
  text: lineOf(MAX_PROPOSAL_LINE),
  scope: lineOf(MAX_PROPOSAL_LINE),
};

/** A rule or a guidance change, as its cropper writes it: it cites its sources. */
const Sourced = z.strictObject({
  ...proposalLines,
  kind: z.enum(['rule', 'guidance']),
  // Checked against the Brewery's recipes by `learningListOutDocOf`.
  recipe: NonEmpty,
  sources: ProposalSources,
});
export type LearningProposal = z.infer<typeof Sourced>;

/** A curation (ADR 1189): it names the rules it is about, by id, and cites no attempt. */
const Curation = z.discriminatedUnion('kind', [
  z.strictObject({
    ...proposalLines,
    kind: z.enum(['merge', 'combine']),
    rules: z.array(PathSafeId).min(2).max(MOST_CURATION_RULES),
  }),
  z.strictObject({
    ...proposalLines,
    kind: z.literal('retire'),
    rules: z.array(PathSafeId).min(1).max(MOST_CURATION_RULES),
  }),
]);
export type LearningCuration = z.infer<typeof Curation>;

/** Any proposal of a learning list. */
export type Proposed = LearningProposal | LearningCuration;
const Proposal = z.discriminatedUnion('kind', [Sourced, ...Curation.options]);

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
  check?: (proposals: readonly Proposed[]) => ProposalCheck,
): z.ZodType<ReadOutDoc> =>
  Listed.superRefine((doc, ctx) => {
    if (doc.status !== 'needs_input') return;
    doc.proposals.forEach((proposal, at) => {
      if (!('recipe' in proposal) || recipes.includes(proposal.recipe)) return;
      ctx.addIssue({
        code: 'custom',
        message: `Must be a recipe the Brewery has (${recipes.join(', ')}): it has no ${proposal.recipe}`,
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
