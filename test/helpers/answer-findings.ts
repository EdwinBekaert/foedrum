// A person's answer to the open findings of batch `b1`'s findings stop (ADR 0469), for tests.

import type { Command } from '../../src/engine/decide.ts';

/**
 * The numbers marked fix and ignore, as `foedrum answer <n> fix … ignore …` gives them, a note, and
 * `gauger`: the numbers of the findings about a test file the batch's Gauger committed (ADR 0506).
 */
export const answerFindings = (
  fix: number[],
  ignore: number[],
  { note, gauger }: { note?: string; gauger?: number[] } = {},
): Command => ({
  kind: 'answer',
  batchId: 'b1',
  answers: [],
  findings: { fix, ignore, ...(gauger === undefined ? {} : { gauger }) },
  ...(note === undefined ? {} : { note }),
  by: 'octocat',
  via: 'comment',
});
