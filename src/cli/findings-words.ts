// The words `foedrum answer` takes for the open findings of a findings stop (ADR 0469): `fix` and
// `ignore`, each at most once, each with the numbers `foedrum stuck` lists, separated by commas.

import { FINDINGS_ANSWER } from '../engine/status-comment.ts';

/** The numbers of the findings a person marks to fix and to ignore. */
export interface FindingNumbers {
  fix: number[];
  ignore: number[];
}

/**
 * The lists `words` give, in whatever order, or why they are not the form `fix 1,3 ignore 2`, with
 * the line to type for the batch `called`. Whether each number is an open finding, and each open
 * finding is in a list, is the engine's to check.
 */
export const findingsWords = (
  words: readonly string[],
  called: string,
): FindingNumbers | { refused: string } => {
  const lists: FindingNumbers = { fix: [], ignore: [] };
  const given = new Set<string>();
  for (let at = 0; at < words.length; at += 2) {
    const word = words[at];
    const numbers = words[at + 1];
    if (
      (word !== 'fix' && word !== 'ignore') ||
      given.has(word) ||
      numbers === undefined ||
      !/^\d+(?:,\d+)*$/.test(numbers)
    ) {
      return {
        refused: `answer fix and ignore, each once, with finding numbers separated by commas: foedrum answer ${called} ${FINDINGS_ANSWER}`,
      };
    }
    given.add(word);
    lists[word] = numbers.split(',').map(Number);
  }
  return lists;
};
