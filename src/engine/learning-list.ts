// The question of a step that chooses proposals, and a person's answer to it (ADR 0908a): the
// engine builds the numbered question from the proposals, and reads the answer as the numbers
// accepted. Pure: no process starts.

import type { LearningProposal } from '../schemas/learning-list.ts';
import type { Question } from '../schemas/step-outcome.ts';

/**
 * The one question of a list of `proposals`: an option for each, in order, one line numbered from 1,
 * then `none`.
 */
export const learningQuestion = (_proposals: readonly LearningProposal[]): Question => {
  throw new Error('not implemented');
};

/**
 * The numbers a person's `answer` accepts among `count` proposals: numbers separated by commas, each
 * once, or `none`; otherwise refused, with the line to type.
 */
export const readAccepted = (
  _answer: string,
  _count: number,
): { accepted: readonly number[] } | { refused: string } => {
  throw new Error('not implemented');
};
