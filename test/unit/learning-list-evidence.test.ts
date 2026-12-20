// The corners of the evidence an option quotes: a count of one, a line break JSON keeps,
// and an attempt that never finished (counted as a source not shown). Folded events; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import type { Event, Receipt } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { RULE_PLACE, RULE_PLACE_SHOWN, WHY_SHOWN } from '../helpers/learning-store.ts';

const at = '2026-10-15T12:00:00.000Z';
const ref = { batchId: '1-1', stepId: 'gauge' };

const receipt: Receipt = {
  complete: true,
  turns: 2,
  edits: 0,
  toolErrors: [{ tool: 'Read', count: 1, prefixes: [] }],
  denied: [],
};

// A proposal names the repository, the scope object and the kind of its rule, spread in from RULE_PLACE.
const proposalOf = (attempts: number[]): LearningProposal =>
  ({
    id: 'one',
    kind: 'rule',
    text: 'A stub throws not implemented',
    ...RULE_PLACE,
    recipe: 'stout',
    sources: attempts.map((attempt) => ({ batch: '1-1', step: 'gauge', attempt })),
  }) as unknown as LearningProposal;

const optionOf = (events: Event[], attempts: number[]): string => {
  const state = fold([
    eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy: at }),
    recipeChosenBy.label({ batchId: '1-1', recipe: 'stout', reason: 'label' }),
    ...events,
  ]);
  return learningQuestion([proposalOf(attempts)], [], state).options[0] ?? '';
};

describe('learningQuestion: the evidence of an attempt (ADR 0908a)', () => {
  it('counts one tool error in the singular', () => {
    const option = optionOf(
      [
        eventBuilders['step.scheduled']({ ...ref, attempt: 1, deadlineAt: at }),
        eventBuilders['step.started']({ ...ref, attempt: 1, at }),
        eventBuilders['step.finished']({ ...ref, attempt: 1, at, receipt }),
      ],
      [1],
    );
    assert.match(option, /\(2 turns, 1 tool error\)/);
  });

  it('counts the tool errors of every tool family together', () => {
    const families: Receipt = {
      ...receipt,
      toolErrors: [
        { tool: 'Read', count: 2, prefixes: [] },
        { tool: 'Bash', count: 1, prefixes: ['npm'] },
      ],
    };
    const option = optionOf(
      [
        eventBuilders['step.scheduled']({ ...ref, attempt: 1, deadlineAt: at }),
        eventBuilders['step.started']({ ...ref, attempt: 1, at }),
        eventBuilders['step.finished']({ ...ref, attempt: 1, at, receipt: families }),
      ],
      [1],
    );
    assert.match(option, /\(2 turns, 3 tool errors\)/);
  });

  it('escapes the Unicode line breaks of a handover line, which JSON keeps as they are', () => {
    const line = `one${String.fromCodePoint(0x2028)}two${String.fromCodePoint(0x2029)}three`;
    const option = optionOf(
      [
        eventBuilders['step.scheduled']({ ...ref, attempt: 1, deadlineAt: at }),
        eventBuilders['step.started']({ ...ref, attempt: 1, at }),
        eventBuilders['step.finished']({ ...ref, attempt: 1, at, handover: [line] }),
      ],
      [1],
    );
    assert.ok(option.endsWith(': "one\\u2028two\\u2029three"'), option);
  });

  it('shows no evidence of an attempt that has not finished, and counts it as one more source', () => {
    const option = optionOf(
      [
        eventBuilders['step.scheduled']({ ...ref, attempt: 1, deadlineAt: at }),
        eventBuilders['step.started']({ ...ref, attempt: 1, at }),
      ],
      [1],
    );
    assert.equal(
      option,
      `1. rule: A stub throws not implemented (${RULE_PLACE_SHOWN}) ${WHY_SHOWN} and 1 more source`,
    );
  });
});
