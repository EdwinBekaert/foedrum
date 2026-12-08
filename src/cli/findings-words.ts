// The words `foedrum answer` takes for the open findings of a findings stop: `fix` and `ignore`,
// each at most once, each with the numbers `foedrum stuck` lists, separated by commas, or one of
// them with `all` for every open finding and no other list (ADR 0533).

import { FINDINGS_ANSWER } from '../engine/status-comment.ts';

/** The numbers of the findings a person marks to fix and to ignore, or `all` of them in one list. */
export interface FindingNumbers {
  fix: number[] | 'all';
  ignore: number[] | 'all';
  /** The fix numbers given a word, by word; absent when no number was. */
  words?: { context?: number[]; call?: number[]; engine?: number[] };
}

/**
 * The lists `words` give, in whatever order, or why they are not the form `fix 1,3 ignore 2` or
 * `fix all`, with the line to type for the batch `called`. Whether each number is an open finding,
 * and each open finding is in a list, is the engine's to check.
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
      !/^(?:all|\d+(?:,\d+)*)$/.test(numbers)
    ) {
      return {
        refused: `answer fix and ignore, each once, with finding numbers separated by commas: foedrum answer ${called} ${FINDINGS_ANSWER}`,
      };
    }
    given.add(word);
    lists[word] = numbers === 'all' ? 'all' : numbers.split(',').map(Number);
  }
  if (given.size > 1 && (lists.fix === 'all' || lists.ignore === 'all')) {
    return {
      refused: `all already names every open finding, so no other list goes with it: foedrum answer ${called} fix all, or foedrum answer ${called} ignore all`,
    };
  }
  return lists;
};
