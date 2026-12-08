// A person's answer to the open findings of batch `b1`'s findings stop, for tests.

import type { Command } from '../../src/engine/decide.ts';

/**
 * The numbers marked fix and ignore, as `foedrum answer <n> fix … ignore …` gives them, a note, and
 * `gauger`: the numbers of the findings about a test file the batch's Gauger committed, and `words`:
 * the fix numbers given a word, as `foedrum answer <n> fix 1:call` gives them.
 */
export const answerFindings = (
  fix: number[],
  ignore: number[],
  {
    note,
    gauger,
    words,
  }: {
    note?: string;
    gauger?: number[];
    words?: { context?: number[]; call?: number[]; engine?: number[] };
  } = {},
): Command => ({
  kind: 'answer',
  batchId: 'b1',
  answers: [],
  findings: {
    fix,
    ignore,
    ...(gauger === undefined ? {} : { gauger }),
    ...(words === undefined ? {} : { words }),
  },
  ...(note === undefined ? {} : { note }),
  by: 'octocat',
  via: 'comment',
});
