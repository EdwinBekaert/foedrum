// The learning list out doc (ADR 0908a): the proposals of a step that chooses proposals, each a
// rule or a guidance change a person accepts by its number. Built per step from the names of the
// recipes the Brewery has, as a recipe choice's is from the recipes it may offer.

import type { OutDocFrontmatter } from './out-doc.ts';
import type { z } from './zod.ts';

/** The name of a learning list's out doc schema (`output.schema`). */
export const LEARNING_LIST = 'learningList';

/** The longest `text` and `scope` of a proposal, each one line. */
export const MAX_PROPOSAL_LINE = 300;

/** What an attempt of a proposal came from: the step and attempt of a batch. */
export interface ProposalSource {
  batch: string;
  step: string;
  attempt: number;
}

/** One proposal of a learning list, as its cropper writes it. */
export interface LearningProposal {
  /** One path segment. */
  id: string;
  kind: 'rule' | 'guidance';
  text: string;
  scope: string;
  /** A recipe the Brewery has. */
  recipe: string;
  sources: readonly ProposalSource[];
}

/**
 * The out doc of a step that chooses proposals, among `recipes`: `needs_input` with the proposals,
 * and no questions of its own, since the engine builds the question from them; or `blocked` or
 * `failed` as for any brewer.
 */
export const learningListOutDocOf = (_recipes: readonly string[]): z.ZodType<OutDocFrontmatter> => {
  throw new Error('not implemented');
};
