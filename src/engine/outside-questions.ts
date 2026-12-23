// The outside questions of a batch, which its Innkeeper named and its Hop scout looks up.

import { flatLine } from '../brewers/input-text.ts';
import { type Scouted, scoutedOf } from '../schemas/scouting.ts';
import type { Batch } from './fold.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { succeededIn } from './succeeded-attempt.ts';

/**
 * The outside questions of `batch`: those the latest question of a recipe choice carries, however
 * its recipe was then chosen; none when no step asked one.
 */
export const outsideQuestionsOf = ({ steps }: Pick<Batch, 'steps'>): readonly string[] => {
  for (const { attempts } of steps.values()) {
    const asked = [...attempts.values()].findLast(
      (attempt) => attempt.phase === 'finished' && attempt.outcome.kind === 'needs_input',
    );
    if (asked?.phase !== 'finished' || asked.outcome.kind !== 'needs_input') continue;
    const outside = asked.outcome.questions.flatMap((question) => question.outside ?? []);
    if (outside.length > 0) return outside;
  }
  return [];
};

/** Why the scout step of `batch` is not run, or undefined when it looks its questions up. */
export const scoutSkipOf = (batch: Batch, webAccess: boolean): string | undefined => {
  if (outsideQuestionsOf(batch).length === 0) return 'the order has no outside question';
  return webAccess ? undefined : 'web access is off';
};

const READ = {
  source: 'read at a source',
  memory: 'from memory, not read at a source',
} as const;

/** The answers of the scout of `step`, each text on its line and none that looks like a secret. */
const answersText = (
  questions: readonly string[],
  { answers, surprises = [] }: Scouted,
  step: string,
): string => {
  // No commit is known here, so a full commit hash counts as a secret too.
  const told = (text: string): string => withoutSecrets(flatLine(text), step, () => false);
  // A scout that was done answered each question, in their order.
  const each = answers.flatMap(({ answer, sources, read, open }, at) => [
    `Question: ${flatLine(String(questions[at]))}`,
    `Answer (${READ[read]}): ${told(answer)}`,
    ...sources.map((address) => `Address: ${told(address)}`),
    ...(open === undefined ? [] : [`Still open: ${told(open)}`]),
    '',
  ]);
  const also =
    surprises.length === 0
      ? []
      : [
          'Also came across, which could surprise whoever builds this:',
          ...surprises.map((surprise) => `- ${told(surprise)}`),
        ];
  return [...each, ...also].join('\n').trimEnd();
};

/** The texts of the inputs about outside questions, by their source; one left out has none. */
export interface OutsideTexts {
  'outside-questions'?: string;
  'outside-answers'?: string;
}

/**
 * What a brewer may read of the outside questions of `batch`: the questions, and, in a recipe with
 * the scout step `scout`, its answers or that they were not looked up. Empty without a question.
 */
export const outsideTexts = (batch: Batch, scout: string | undefined): OutsideTexts => {
  const questions = outsideQuestionsOf(batch);
  if (questions.length === 0) return {};
  const asked = questions.map((question, at) => `${at + 1}. ${flatLine(question)}`).join('\n');
  if (scout === undefined) return { 'outside-questions': asked };
  const scouted = scoutedOf(succeededIn(batch, scout)?.outcome.output);
  const answers =
    scouted === undefined
      ? `These questions were not looked up:\n${asked}`
      : answersText(questions, scouted, scout);
  return { 'outside-questions': asked, 'outside-answers': answers };
};
