// How the input of a rewind's note says where it comes from (ADR 1638): a later round's source
// names an earlier rewind, the rewind's own round and a fix answer's note do not.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rewindNoteOf } from '../../src/brewers/attempt-notes.ts';
import { assembleBrewerPrompt, type PromptInput } from '../../src/brewers/prompt.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { findingsStopReason } from '../helpers/findings-stop.ts';
import { attemptOf as attempt, batchOf, deadlineAt, rewoundTo } from '../helpers/rewind-events.ts';

const note = 'Put every test/integration file back as on main';
const viaGreen = { from: 'green', why: 'failed' } as const;

const round2 = { batchId: '12-1', stepId: 'implement', attempt: 2 };

/** implement#2, the rewind's round, ran, and a route of green sent implement back as #3. */
const afterRoute: Event[] = [
  ...attempt('implement', 1),
  rewoundTo('implement', note),
  eventBuilders['step.scheduled']({ batchId: '12-1', stepId: 'implement', attempt: 2, deadlineAt }),
  eventBuilders['step.started'](round2),
  eventBuilders['step.finished']({ ...round2, outcome: { kind: 'succeeded', output: null } }),
  ...attempt('implement', 3, { route: viaGreen }),
];

const sourceAt = (events: readonly Event[], number: number) =>
  rewindNoteOf(batchOf(events), { batchId: '12-1', stepId: 'implement', attempt: number })?.source;

describe('the source of a rewind note (ADR 1638)', () => {
  it('names no earlier round for the round the rewind scheduled', () => {
    assert.deepEqual(sourceAt(afterRoute, 2), { kind: 'rewind', step: 'implement' });
  });

  it('names an earlier round for a later round of the step', () => {
    assert.deepEqual(sourceAt(afterRoute, 3), { kind: 'rewind', step: 'implement', later: true });
  });

  it("names no earlier round for a fix answer's own note, in the round after a rewind", () => {
    const events: Event[] = [
      ...afterRoute,
      eventBuilders['batch.stuck']({
        batchId: '12-1',
        reason: findingsStopReason(),
        options: ['answer', 'retry', 'skip', 'recipe', 'rewind', 'cancel'],
      }),
      eventBuilders['batch.resumed']({
        batchId: '12-1',
        action: 'answer',
        findings: { fix: [1], ignore: [2] },
        note: 'Start with the poll',
      }),
      ...attempt('implement', 4, { route: { from: 'taste', why: 'findings' } }),
    ];
    assert.deepEqual(sourceAt(events, 4), { kind: 'rewind', step: 'implement' });
  });

  it('is told to the brewer as an earlier rewind for a later round, and not for the first', () => {
    const prompt = (later: boolean): string => {
      const input: PromptInput = {
        name: 'rewind',
        source: { kind: 'rewind', step: 'implement', ...(later ? { later: true } : {}) },
        text: note,
      };
      const result = assembleBrewerPrompt('Do the step.', [input], (size) => Buffer.alloc(size, 1));
      assert.equal(result.kind, 'assembled');
      return result.kind === 'assembled' ? result.prompt : '';
    };
    assert.match(prompt(true), /rewound the batch to it in an earlier round, with this note/);
    assert.doesNotMatch(prompt(false), /earlier round/);
    assert.match(prompt(false), /rewound the batch to it, with this note/);
  });
});
