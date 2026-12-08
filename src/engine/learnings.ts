// The `learnings` input of a brewer that proposes what the Brewery learns: every batch the store
// holds, as the engine counts it and the model text it quoted, built from the fold with no model.

import type { HouseYeastRule } from '../schemas/house-yeast.ts';
import type { State } from './fold.ts';

/** A house-yeast rule the base already holds: its frontmatter and its text. */
export interface BaseRule {
  rule: HouseYeastRule;
  body: string;
}

/** The text a brewer reads as its `learnings` input. */
export interface LearningsInput {
  text: string;
}

/** The learnings of every batch in `state`, with the rules `rulesAtBase` the base already holds. */
export const learningsInput = (
  _state: State,
  _rulesAtBase: readonly BaseRule[],
): LearningsInput => {
  throw new Error('not implemented');
};
