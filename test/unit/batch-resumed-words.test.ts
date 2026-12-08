// What `batch.resumed` takes of the words a person gives the findings they mark fix: `context`,
// `call` or `engine`, per fix number, on an answer's `findings`. Each refusal test sits beside a
// test that the same shape without the fault is taken, so it cannot pass by refusing everything.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { admit } from '../../src/engine/admit.ts';
import { fold } from '../../src/engine/fold.ts';
import { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { findingsStopEvents } from '../helpers/findings-stop.ts';

/** The `findings` of an answer, with `words` as a person gives them, of any word. */
interface Findings {
  fix: number[];
  ignore: number[];
  gauger?: number[];
  words?: object;
}

/** An answer to the open findings as the decider records it, its `findings` as given. */
const answering = (findings: Findings) => ({
  ...eventBuilders['batch.resumed']({
    batchId: 'b1',
    by: 'octocat',
    via: 'comment',
    action: 'answer',
  }),
  findings,
});
const taken = (findings: Findings): boolean => Event.safeParse(answering(findings)).success;
/** The first key of each issue's path when `findings` is refused; nothing when it is taken. */
const refusedAt = (findings: Findings): string[] | undefined => {
  const parsed = Event.safeParse(answering(findings));
  return parsed.success ? undefined : parsed.error.issues.map((issue) => String(issue.path[0]));
};

describe('the words of an answer in batch.resumed (ADR 0837)', () => {
  it('takes a word for each fix number', () => {
    assert.equal(taken({ fix: [1, 2], ignore: [], words: { call: [1], context: [2] } }), true);
  });

  it('takes the word engine', () => {
    assert.equal(taken({ fix: [1], ignore: [2], words: { engine: [1] } }), true);
  });

  it('takes a word for some of the fix numbers only', () => {
    assert.equal(taken({ fix: [1, 2], ignore: [], words: { call: [1] } }), true);
  });

  it('takes words beside the Gauger’s numbers', () => {
    assert.equal(
      taken({ fix: [1, 2], ignore: [], gauger: [1], words: { call: [1], engine: [2] } }),
      true,
    );
  });

  it('takes a word on a fix number and refuses it on a number marked ignore, at the findings', () => {
    assert.equal(taken({ fix: [1], ignore: [2], words: { call: [1] } }), true);
    assert.deepEqual(refusedAt({ fix: [1], ignore: [2], words: { call: [2] } }), ['findings']);
  });

  it('takes a word on a fix number and refuses it on a number in no list, at the findings', () => {
    assert.equal(taken({ fix: [1], ignore: [], words: { engine: [1] } }), true);
    assert.deepEqual(refusedAt({ fix: [1], ignore: [], words: { engine: [3] } }), ['findings']);
  });

  it('takes one word for a fix number and refuses two, at the findings', () => {
    assert.equal(taken({ fix: [1, 2], ignore: [], words: { call: [1], context: [2] } }), true);
    assert.deepEqual(refusedAt({ fix: [1, 2], ignore: [], words: { call: [1], context: [1] } }), [
      'findings',
    ]);
  });

  it('takes the three words together', () => {
    assert.equal(
      taken({ fix: [1, 2, 3], ignore: [], words: { context: [1], call: [2], engine: [3] } }),
      true,
    );
  });

  it('takes a word of the three and refuses another word in its place, at the findings', () => {
    assert.equal(taken({ fix: [1], ignore: [], words: { context: [1] } }), true);
    assert.deepEqual(refusedAt({ fix: [1], ignore: [], words: { luck: [1] } }), ['findings']);
  });
});

describe('the guard before append for the words of an answer (ADR 0837)', () => {
  const stop = () => fold(findingsStopEvents());
  const answer = (findings: Findings) => [answering(findings)];

  it('lets an answer with the words of its fix numbers through', () => {
    const decision = admit(stop(), answer({ fix: [1, 2], ignore: [], words: { call: [1] } }));
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  });

  it('lets the same answer without words through: regression test', () => {
    const decision = admit(stop(), answer({ fix: [1, 2], ignore: [] }));
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  });
});
