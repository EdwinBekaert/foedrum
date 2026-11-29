// A person's answer to the open findings of batch `b1`'s findings stop (ADR 0469), for tests.

import type { Command } from '../../src/engine/decide.ts';

/** The numbers marked fix and ignore, as `foedrum answer <n> fix … ignore …` gives them, and a note. */
export const answerFindings = (
  fix: number[],
  ignore: number[],
  more: { note?: string } = {},
): Command => ({
  kind: 'answer',
  batchId: 'b1',
  answers: [],
  findings: { fix, ignore },
  ...more,
  by: 'octocat',
  via: 'comment',
});
