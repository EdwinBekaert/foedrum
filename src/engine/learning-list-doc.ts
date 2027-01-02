// The schema a step that chooses proposals has its out doc read with: the listing of
// src/schemas/learning-list.ts, held to what the Brewery has and turned into the question a person
// answers.

import { Listed, type Proposed } from '../schemas/learning-list.ts';
import { BREWERY } from '../schemas/lesson.ts';
import type { ReadOutDoc } from '../schemas/out-doc.ts';
import type { z } from '../schemas/zod.ts';
import { learningQuestion, leftOutLine, type ProposalCheck } from './learning-list.ts';

/**
 * The out doc of a step that chooses proposals, among `recipes`: `needs_input` with the proposals,
 * and no questions of its own, since the engine builds the question from them; or `blocked` or
 * `failed` as for any brewer. A rule or a curation is written to `brewery` or to one of the
 * Brewery's `repositories`, and no other, since the repository it names decides where it is later
 * pushed.
 * It reads as the contract's `needs_input` with that question, of the proposals `check` keeps (all of
 * them without one), or as `done` when it keeps none.
 */
export const learningListOutDocOf = (
  recipes: readonly string[],
  check?: (proposals: readonly Proposed[]) => ProposalCheck,
  repositories: readonly string[] = [],
): z.ZodType<ReadOutDoc> =>
  Listed.superRefine((doc, ctx) => {
    if (doc.status !== 'needs_input') return;
    const repos = [BREWERY, ...repositories];
    doc.proposals.forEach((proposal, at) => {
      if ('recipe' in proposal && !recipes.includes(proposal.recipe)) {
        ctx.addIssue({
          code: 'custom',
          message: `Must be a recipe the Brewery has (${recipes.join(', ')}): it has no ${proposal.recipe}`,
          path: ['proposals', at, 'recipe'],
        });
      }
      if ('repo' in proposal && !repos.includes(proposal.repo)) {
        ctx.addIssue({
          code: 'custom',
          message: `Must be one of ${repos.join(', ')}: it has no ${proposal.repo}`,
          path: ['proposals', at, 'repo'],
        });
      }
    });
  }).transform((doc): ReadOutDoc => {
    if (doc.status !== 'needs_input') return doc;
    const { proposals, ...rest } = doc;
    const { kept, refused, store, mayQuote } = check?.(proposals) ?? {
      kept: proposals,
      refused: [],
    };
    if (kept.length === 0) {
      const { assumptions, dispositions } = rest;
      return {
        status: 'done',
        summary: leftOutLine(refused, proposals.length),
        assumptions,
        ...(dispositions === undefined ? {} : { dispositions }),
      };
    }
    return { ...rest, questions: [learningQuestion(kept, refused, store, mayQuote)] };
  });
