// The question of a step that chooses proposals, and a person's answer to it (ADR 0908a): the
// engine builds the numbered question from the proposals, and reads the answer as the numbers
// accepted. Pure: no process starts.

import type { LearningProposal } from '../schemas/learning-list.ts';
import type { Question } from '../schemas/step-outcome.ts';

/** The answer that accepts no proposal. */
const NONE = 'none';

/**
 * The one question of a list of `proposals`: an option for each, in order, one line numbered from 1,
 * then `none`. It recommends `none`, since nothing the Brewery learns changes without a person's yes.
 */
export const learningQuestion = (proposals: readonly LearningProposal[]): Question => ({
  q: 'Which proposals do you accept?',
  options: [
    ...proposals.map(({ kind, text, scope }, at) => `${at + 1}. ${kind}: ${text} (${scope})`),
    NONE,
  ],
  recommended: NONE,
  whyBlocking: 'A person accepts what the Brewery learns, by the numbers of its proposals',
});

/** What the store records of the batches a list's proposals cite and of the lists a person answered. */
export interface LessonFacts {
  /** Every batch of the store in the store's order, and whether a sign of a wrong recipe is on it. */
  batches: readonly { id: string; signed: boolean }[];
  /** A proposal an earlier list offered and its answer left out, with the batch that list was in. */
  rejected: readonly { id: string; batch: string; sources: LearningProposal['sources'] }[];
}

/** The proposals of a list that reach a person, and those the check refused with the reason. */
export interface ProposalCheck {
  kept: readonly LearningProposal[];
  refused: readonly { id: string; why: string }[];
}

/**
 * Holds each of `proposals` to `lessonRepeats` distinct batches of `facts` that cite it, through the
 * shared counter of ADR 0908b.
 */
export const checkProposals = (
  _proposals: readonly LearningProposal[],
  _facts: LessonFacts,
  _lessonRepeats: number,
): ProposalCheck => {
  throw new Error('not implemented');
};

/**
 * The numbers a person's `answer` accepts among `count` proposals: numbers separated by commas, each
 * once, or `none`; otherwise refused, with the line to type.
 */
export const readAccepted = (
  answer: string,
  count: number,
): { accepted: readonly number[] } | { refused: string } => {
  if (answer === NONE) return { accepted: [] };
  const numbers = answer.split(',').map((word) => (/^[1-9][0-9]*$/.test(word) ? Number(word) : 0));
  if (
    numbers.every((number) => number >= 1 && number <= count) &&
    new Set(numbers).size === numbers.length
  ) {
    return { accepted: numbers };
  }
  return {
    refused: `"${answer}" is not an answer: give the numbers of the proposals to accept, from 1 to ${count}, separated by commas and each once, or ${NONE}`,
  };
};
