// The learning list out doc (ADR 0908a): the proposals of a step that chooses proposals, each a
// rule or a guidance change a person accepts by its number. Built per step from the names of the
// recipes the Brewery has, as a recipe choice's is from the recipes it may offer.

import { learningQuestion, leftOutLine, type ProposalCheck } from '../engine/learning-list.ts';
import { HouseYeastRule } from './house-yeast.ts';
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
  // The three fields of a rule's file; `learningListOutDocOf` asks them of a rule and refuses them on guidance.
  ruleKind: HouseYeastRule.shape.kind.optional(),
  lens: HouseYeastRule.shape.scope.shape.lens,
  language: HouseYeastRule.shape.scope.shape.language,
  text: lineOf(MAX_PROPOSAL_LINE),
  scope: lineOf(MAX_PROPOSAL_LINE),
  // Checked against the Brewery's recipes by `learningListOutDocOf`.
  recipe: NonEmpty,
  // `brewery` or a repository of the Brewery, checked by `learningListOutDocOf`.
  target: NonEmpty,
  change: z.enum(['new', 'merge', 'combine', 'retire']),
  // The rules it replaces, each one path segment: a file is named by it.
  replaces: z.array(PathSafeId),
  sources: ProposalSources,
});
export type LearningProposal = z.infer<typeof Proposal>;

/** How many rules each change replaces. */
const REPLACES = {
  new: { ok: (count: number) => count === 0, says: 'no rule' },
  merge: { ok: (count: number) => count === 1, says: 'one rule' },
  combine: { ok: (count: number) => count >= 2, says: 'two or more rules' },
  retire: { ok: (count: number) => count === 1, says: 'one rule' },
} as const;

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
 * The out doc of a step that chooses proposals, among `recipes` and the Brewery's `repositories` (by
 * owner/name, the targets besides the Brewery): `needs_input` with the proposals, and no questions
 * of its own, since the engine builds the question from them; or `blocked` or `failed` as for any
 * brewer. It reads as the contract's `needs_input` with that question, of the proposals `check`
 * keeps (all of them without one), or as `done` when it keeps none (ADR 0908e, ADR 1190a).
 */
export const learningListOutDocOf = (
  recipes: readonly string[],
  repositories: readonly string[],
  check?: (proposals: readonly LearningProposal[]) => ProposalCheck,
): z.ZodType<ReadOutDoc> =>
  Listed.superRefine((doc, ctx) => {
    if (doc.status !== 'needs_input') return;
    doc.proposals.forEach((proposal, at) => {
      const refuse = (field: string, message: string) =>
        ctx.addIssue({ code: 'custom', message, path: ['proposals', at, field] });
      const { recipe, target, change, replaces } = proposal;
      if (!recipes.includes(recipe)) {
        refuse(
          'recipe',
          `Must be a recipe the Brewery has (${recipes.join(', ')}): it has no ${recipe}`,
        );
      }
      if (target !== 'brewery' && !repositories.includes(target)) {
        refuse(
          'target',
          `Must be brewery or a repository the Brewery lists (${repositories.join(', ')}): it lists no ${target}`,
        );
      }
      if (!REPLACES[change].ok(replaces.length)) {
        refuse(
          'replaces',
          `A ${change} replaces ${REPLACES[change].says}: it replaces ${replaces.length}`,
        );
      }
      if (proposal.kind === 'rule') {
        if (proposal.ruleKind === undefined) refuse('ruleKind', 'A rule is structural or semantic');
        return;
      }
      for (const field of ['ruleKind', 'lens', 'language'] as const) {
        if (proposal[field] !== undefined) refuse(field, `Only a rule has a ${field}`);
      }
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
