// The corners of the evidence an option quotes: a count of one, a line break JSON keeps,
// and an attempt that never finished (counted as a source not shown). Folded events; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import type { Event, Receipt } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { exceptionProposal } from '../helpers/exception-proposal.ts';
import { cite, RULE_PLACE, RULE_PLACE_SHOWN, WHY_SHOWN } from '../helpers/learning-store.ts';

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

  it("quotes in an exception's option the dismissals of its rule by the attempts it cites", () => {
    const argued = 'a fake clock drives the poll';
    const dismissed = (why: string) => ({ disposition: 'dismissed', why });
    const dispositions = [
      dismissed(`poll-rule does not apply: ${argued} ${'y'.repeat(2000)}`),
      dismissed('name-rule is about exports'),
    ];
    const output = { status: 'done', summary: 'Done', assumptions: [], dispositions };
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy: at }),
      recipeChosenBy.label({ batchId: '1-1', recipe: 'stout', reason: 'label' }),
      eventBuilders['step.scheduled']({ ...ref, attempt: 1, deadlineAt: at }),
      eventBuilders['step.started']({ ...ref, attempt: 1, at }),
      eventBuilders['step.finished']({
        ...ref,
        attempt: 1,
        at,
        outcome: { kind: 'succeeded', output },
      }),
    ]);
    const exception = exceptionProposal({ sources: [cite('1-1')] });
    const [option = ''] = learningQuestion([exception], [], state).options;
    assert.match(option, /dismissed a finding on rule poll-rule/);
    assert.ok(option.includes(argued), option);
    assert.doesNotMatch(option, /name-rule/);
    // An option reaches a terminal and a comment whole: a long why is cut.
    assert.ok(!option.includes('y'.repeat(500)), `${option.length} characters`);
  });

  it('leaves out a dismissal whose key the cut of a quoted line would shorten', () => {
    // Built at run time, so no key is written here. It starts near the cut, which would keep too
    // little of it to be read as a key.
    const leak = ['ghp', 'A1b2'.repeat(9)].join('_');
    const why = `poll-rule does not apply: ${'y'.repeat(113)} ${leak}`;
    const dispositions = [{ disposition: 'dismissed', why }];
    const output = { status: 'done', summary: 'Done', assumptions: [], dispositions };
    const state = fold([
      eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy: at }),
      recipeChosenBy.label({ batchId: '1-1', recipe: 'stout', reason: 'label' }),
      eventBuilders['step.scheduled']({ ...ref, attempt: 1, deadlineAt: at }),
      eventBuilders['step.started']({ ...ref, attempt: 1, at }),
      eventBuilders['step.finished']({
        ...ref,
        attempt: 1,
        at,
        outcome: { kind: 'succeeded', output },
      }),
    ]);
    const exception = exceptionProposal({ sources: [cite('1-1')] });
    const [option = ''] = learningQuestion([exception], [], state).options;
    assert.match(option, /dismissed a finding on rule poll-rule: "\[left out: /);
    assert.doesNotMatch(option, /ghp_/);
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
