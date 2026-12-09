// A findings stop a person answered, as events, for tests of `foedrum lenses`.

import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from './events.ts';
import { attempt, blocked, type Found, kept } from './lens-events.ts';
import { stored } from './stored-finding.ts';

/** What a person answers: the fix and ignore numbers, and the fix numbers given a word. */
export interface Answer {
  fix: number[];
  ignore: number[];
  words?: { context?: number[]; call?: number[]; engine?: number[] };
}

/**
 * Attempt `n` of `stepId` blocked by `found`, the batch Stuck with them open, and a person's
 * `answer` to them.
 */
export const blockedAndAnswered = (
  stepId: string,
  n: number,
  found: Found[],
  answer: Answer,
  batchId = 'b1',
): Event[] => [
  ...attempt(batchId, stepId, n, blocked, { findings: kept(0, ...found) }),
  eventBuilders['batch.stuck']({
    batchId,
    reason: {
      kind: 'blocked',
      stepId,
      blockerKind: 'findings',
      summary: 'the Taster asks for changes',
      roundsOut: { rounds: n, open: found.map(stored), more: 0 },
    },
    options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
  }),
  eventBuilders['batch.resumed']({
    batchId,
    by: 'octocat',
    via: 'terminal',
    action: 'answer',
    findings: answer,
  }),
];
