// What `batch.resumed` takes of a person's answer to the open findings of a findings stop (ADR 0469,
// ADR 0491): the `findings` and the `note` belong to an answer, and each number is in one list.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { admit } from '../../src/engine/admit.ts';
import { fold } from '../../src/engine/fold.ts';
import { Event } from '../../src/schemas/events.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';

/** An answer to the open findings of a findings stop, as the decider records it. */
const answer: Extract<Event, { type: 'batch.resumed' }> = {
  type: 'batch.resumed',
  batchId: 'b1',
  by: 'octocat',
  via: 'comment',
  action: 'answer',
  findings: { fix: [1], ignore: [2] },
  note: 'Start with the poll',
};
const otherActions = ['retry', 'skip', 'recipe', 'lauter'] as const;

describe('the answer to the open findings in batch.resumed (regression tests)', () => {
  it('takes the findings of an answer with a note', () => {
    assert.equal(Event.safeParse(answer).success, true);
  });

  it('takes the findings of an answer without a note', () => {
    const { note: _, ...withoutNote } = answer;
    assert.equal(Event.safeParse(withoutNote).success, true);
  });

  it('takes an answer that ignores every finding', () => {
    const all = { ...answer, findings: { fix: [], ignore: [1, 2] } };
    const { note: _, ...withoutNote } = all;
    assert.equal(Event.safeParse(withoutNote).success, true);
  });

  it('takes a retry with neither findings nor a note', () => {
    const { findings: _f, note: _n, ...bare } = answer;
    assert.equal(Event.safeParse({ ...bare, action: 'retry' }).success, true);
  });
});

/** The first key of each issue's path, when the parse of `input` fails; nothing when it succeeds. */
function refusedAt(input: unknown): string[] | undefined {
  const parsed = Event.safeParse(input);
  return parsed.success ? undefined : parsed.error.issues.map((issue) => String(issue.path[0]));
}

describe('the findings and the note of batch.resumed (ADR 0491)', () => {
  for (const action of otherActions) {
    it(`refuse the findings of a ${action}, at the findings`, () => {
      const { note: _, ...withoutNote } = answer;
      assert.deepEqual(refusedAt({ ...withoutNote, action }), ['findings']);
    });

    it(`refuse the note of a ${action}, at the note`, () => {
      const { findings: _, ...withoutFindings } = answer;
      assert.deepEqual(refusedAt({ ...withoutFindings, action }), ['note']);
    });
  }

  it('refuse a finding in both lists, at the findings', () => {
    const both = { ...answer, findings: { fix: [1, 2], ignore: [2] } };
    assert.deepEqual(refusedAt(both), ['findings']);
  });

  it('are refused by the guard before append for a retry of a findings stop', () => {
    const { note: _, ...withoutNote } = answer;
    const decision = admit(fold(findingsStopEvents()), [{ ...withoutNote, action: 'retry' }]);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
  });
});

describe('the guard before append for a retry of a findings stop (ADR 0491)', () => {
  const retry = {
    type: 'batch.resumed',
    batchId: 'b1',
    by: 'octocat',
    via: 'comment',
    action: 'retry',
  } as const;

  it('refuses the findings of a retry at the findings', () => {
    const decision = admit(fold(findingsStopEvents()), [{ ...retry, findings: answer.findings }]);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.match(decision.kind === 'refused' ? decision.reason : '', /at findings/);
  });

  it('refuses the note of a retry at the note', () => {
    const decision = admit(fold(findingsStopEvents()), [{ ...retry, note: 'Start with the poll' }]);
    assert.equal(decision.kind, 'refused', JSON.stringify(decision));
    assert.match(decision.kind === 'refused' ? decision.reason : '', /at note/);
  });

  it('takes the same retry with neither findings nor a note', () => {
    const decision = admit(fold(findingsStopEvents()), [retry]);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  });
});
