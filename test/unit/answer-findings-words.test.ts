// The word a person gives each finding they mark fix (`context`, `call` or `engine`): the answer
// records it on `batch.resumed` beside the fix and ignore lists, and the engine refuses a word on a
// number that is not a fix of the stop. Pure: the events the engine decides are folded.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { answerFindings } from '../helpers/answer-findings.ts';
import {
  accepted,
  refusedWith,
  stopWithOpenFindings,
  withGauger,
} from '../helpers/gauger-answer-stop.ts';

const on = withGauger({}, 5);
/** The findings the answer of the stop records on its `batch.resumed` event. */
const recorded = (command: ReturnType<typeof answerFindings>) => {
  const events = accepted(stopWithOpenFindings(), command, on);
  const resumed = events.find((event) => event.type === 'batch.resumed');
  assert.ok(resumed?.type === 'batch.resumed', JSON.stringify(events));
  return resumed.findings;
};

describe('the words of an answer to the open findings are recorded with it (ADR 0837)', () => {
  it('records the word of each fix number beside the fix and ignore lists', () => {
    assert.deepStrictEqual(
      recorded(answerFindings([1, 2], [], { words: { call: [1], context: [2] } })),
      { fix: [1, 2], ignore: [], words: { call: [1], context: [2] } },
    );
  });

  it('records the numbers of the engine word, with a finding marked ignore beside them', () => {
    assert.deepStrictEqual(recorded(answerFindings([2], [1], { words: { engine: [2] } })), {
      fix: [2],
      ignore: [1],
      words: { engine: [2] },
    });
  });

  it('records only the numbers that were given a word, and leaves the others as no word', () => {
    assert.deepStrictEqual(recorded(answerFindings([1, 2], [], { words: { engine: [2] } })), {
      fix: [1, 2],
      ignore: [],
      words: { engine: [2] },
    });
  });

  it('records the words of an answer that sends the first fix to the Gauger', () => {
    assert.deepStrictEqual(
      recorded(answerFindings([1, 2], [], { gauger: [1], words: { call: [1], engine: [2] } })),
      { fix: [1, 2], ignore: [], gauger: [1], words: { call: [1], engine: [2] } },
    );
  });

  it('records the words of a fix that goes wholly to the Gauger', () => {
    assert.deepStrictEqual(
      recorded(answerFindings([1], [2], { gauger: [1], words: { context: [1] } })),
      { fix: [1], ignore: [2], words: { context: [1] } },
    );
  });

  it('records no words for an answer that gives none: regression test', () => {
    assert.deepStrictEqual(recorded(answerFindings([1], [2])), { fix: [1], ignore: [2] });
  });
});

describe('the engine refuses a word that is not on a fix of the stop (ADR 0837)', () => {
  const stop = stopWithOpenFindings();
  const refuses = (command: ReturnType<typeof answerFindings>, reasonText: RegExp): void =>
    refusedWith(stop, command, on, reasonText);

  it('refuses a word on a finding marked ignore, naming it and the line to type', () => {
    refuses(
      answerFindings([1], [2], { words: { call: [2] } }),
      /finding 2\b[\s\S]*foedrum answer \S+ fix/,
    );
  });

  it('refuses a word on a number that is no open finding, naming it and the line to type', () => {
    refuses(
      answerFindings([1], [2], { words: { engine: [3] } }),
      /finding 3\b[\s\S]*foedrum answer \S+ fix/,
    );
  });

  it('refuses a fix number given two words, naming it and the line to type', () => {
    refuses(
      answerFindings([1, 2], [], { words: { call: [1], context: [1] } }),
      /finding 1\b[\s\S]*foedrum answer \S+ fix/,
    );
  });

  it('refuses a number given the same word twice, naming it and the line to type', () => {
    refuses(
      answerFindings([1, 2], [], { words: { call: [1, 1] } }),
      /finding 1\b[\s\S]*foedrum answer \S+ fix/,
    );
  });

  it('names every wrong word number in one refusal', () => {
    refuses(
      answerFindings([1], [2], { words: { call: [2], context: [3] } }),
      /finding 2\b[\s\S]*finding 3\b/,
    );
  });
});
