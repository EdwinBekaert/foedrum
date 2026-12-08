// `foedrum lenses`: per lens, how many of the findings a person marked fix in an answer to a
// findings stop were given each word (`context`, `call`, `engine`), and how many none.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { recipesRun } from '../../src/cli/brewer-report.ts';
import {
  formatLensReport,
  type LensReport,
  type LensSource,
  lensReport,
} from '../../src/cli/lens-report.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { attempt, blocked, type Found, finding, kept, ordered } from '../helpers/lens-events.ts';

// nip: correctness and acceptance (one-lens steps), together (correctness and security in one Taster).
const source: LensSource = {
  lenses: [
    { name: 'diff/acceptance', path: 'defaults/lenses/diff/acceptance.md' },
    { name: 'diff/correctness', path: 'defaults/lenses/diff/correctness.md' },
    { name: 'diff/security', path: 'lenses/diff/security.md' },
  ],
  step: (recipe, stepId) => {
    if (recipe !== 'nip') return undefined;
    if (stepId === 'correctness') return { lens: 'diff/correctness' };
    if (stepId === 'acceptance') return { lens: 'diff/acceptance' };
    if (stepId === 'together') {
      return { lens: undefined, together: ['diff/correctness', 'diff/security'] };
    }
    return undefined;
  },
};
const report = (events: readonly Event[]): LensReport =>
  lensReport(fold(events), source, recipesRun(events));
const wordsOf = (made: LensReport, name: string) =>
  made.lenses.find((each) => each.name === name)?.words;

/** What a person answers: the fix and ignore numbers, and the fix numbers given a word. */
interface Answer {
  fix: number[];
  ignore: number[];
  words?: { context?: number[]; call?: number[]; engine?: number[] };
}

/**
 * Attempt `n` of `stepId` blocked by `found`, the batch Stuck with them open, and a person's
 * `answer` to them.
 */
const stopAnswered = (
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
      roundsOut: { rounds: n, open: found, more: 0 },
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
const found = (count: number): Found[] =>
  Array.from({ length: count }, (_, at) => finding(`src/f${at + 1}.ts`, at + 1));

describe('lensReport: the words of the findings a person fixed (ADR 0837)', () => {
  it('counts the findings a person marked fix by the word given with each', () => {
    const made = report([
      ...ordered('b1', 1, 'nip'),
      ...stopAnswered('correctness', 1, found(3), {
        fix: [1, 2, 3],
        ignore: [],
        words: { call: [1, 3], context: [2] },
      }),
    ]);
    assert.deepStrictEqual(wordsOf(made, 'diff/correctness'), {
      context: 1,
      call: 2,
      engine: 0,
      none: 0,
    });
  });

  it('counts the engine word', () => {
    const made = report([
      ...ordered('b1', 1, 'nip'),
      ...stopAnswered('correctness', 1, found(1), { fix: [1], ignore: [], words: { engine: [1] } }),
    ]);
    assert.deepStrictEqual(wordsOf(made, 'diff/correctness'), {
      context: 0,
      call: 0,
      engine: 1,
      none: 0,
    });
  });

  it('counts a fix with no word as no word, beside one with a word', () => {
    const made = report([
      ...ordered('b1', 1, 'nip'),
      ...stopAnswered('correctness', 1, found(3), {
        fix: [1, 2],
        ignore: [3],
        words: { engine: [2] },
      }),
    ]);
    assert.deepStrictEqual(wordsOf(made, 'diff/correctness'), {
      context: 0,
      call: 0,
      engine: 1,
      none: 1,
    });
  });

  it('counts a fix of an answer that gave no words as no word', () => {
    const made = report([
      ...ordered('b1', 1, 'nip'),
      ...stopAnswered('correctness', 1, found(2), { fix: [1, 2], ignore: [] }),
    ]);
    assert.deepStrictEqual(wordsOf(made, 'diff/correctness'), {
      context: 0,
      call: 0,
      engine: 0,
      none: 2,
    });
  });

  it('counts no finding the person marked ignore', () => {
    const made = report([
      ...ordered('b1', 1, 'nip'),
      ...stopAnswered('correctness', 1, found(3), {
        fix: [1],
        ignore: [2, 3],
        words: { call: [1] },
      }),
    ]);
    assert.deepStrictEqual(wordsOf(made, 'diff/correctness'), {
      context: 0,
      call: 1,
      engine: 0,
      none: 0,
    });
  });

  it('adds the words of two answers to the same lens, in two batches too', () => {
    const made = report([
      ...ordered('b1', 1, 'nip'),
      ...stopAnswered('correctness', 1, found(3), {
        fix: [1, 2],
        ignore: [3],
        words: { call: [1] },
      }),
      ...stopAnswered('correctness', 2, found(1), { fix: [1], ignore: [], words: { call: [1] } }),
      ...ordered('b2', 2, 'nip'),
      ...stopAnswered(
        'correctness',
        1,
        found(2),
        { fix: [1], ignore: [2], words: { context: [1] } },
        'b2',
      ),
    ]);
    assert.deepStrictEqual(wordsOf(made, 'diff/correctness'), {
      context: 1,
      call: 2,
      engine: 0,
      none: 1,
    });
  });

  it('gives each finding of lenses together to the lens it names', () => {
    const made = report([
      ...ordered('b1', 1, 'nip'),
      ...stopAnswered(
        'together',
        1,
        [finding('src/a.ts', 1, 'diff/correctness'), finding('src/b.ts', 2, 'diff/security')],
        { fix: [1, 2], ignore: [], words: { call: [1], context: [2] } },
      ),
    ]);
    assert.deepStrictEqual(wordsOf(made, 'diff/correctness'), {
      context: 0,
      call: 1,
      engine: 0,
      none: 0,
    });
    assert.deepStrictEqual(wordsOf(made, 'diff/security'), {
      context: 1,
      call: 0,
      engine: 0,
      none: 0,
    });
  });

  it('counts the words under the lens of the step that stopped, not another lens', () => {
    const made = report([
      ...ordered('b1', 1, 'nip'),
      ...stopAnswered('acceptance', 1, found(1), { fix: [1], ignore: [], words: { call: [1] } }),
    ]);
    assert.deepStrictEqual(wordsOf(made, 'diff/acceptance'), {
      context: 0,
      call: 1,
      engine: 0,
      none: 0,
    });
    assert.equal(wordsOf(made, 'diff/correctness'), undefined);
  });

  it('gives a lens no words while no person fixed a finding of it: regression test', () => {
    const made = report([
      ...ordered('b1', 1, 'nip'),
      ...attempt('b1', 'correctness', 1, blocked, { findings: kept(0, ...found(2)) }),
    ]);
    const correctness = made.lenses.find(({ name }) => name === 'diff/correctness');
    assert.equal(correctness?.rounds, 1);
    assert.equal(correctness?.words, undefined);
  });
});

describe('formatLensReport: the words of the fixed findings (ADR 0837)', () => {
  const printed = (events: Event[]): string => formatLensReport(report(events));

  it('prints the non-zero counts of the words after how the findings ended, then no word', () => {
    const text = printed([
      ...ordered('b1', 1, 'nip'),
      ...stopAnswered('correctness', 1, found(6), {
        fix: [1, 2, 3, 4, 5, 6],
        ignore: [],
        words: { context: [1], call: [2, 3], engine: [4] },
      }),
    ]);
    assert.match(
      text,
      /\n {2}ended: .*\n {2}fixed by word: 1 context, 2 call, 1 engine, 2 no word\n/,
    );
  });

  it('leaves out the words that no finding was given', () => {
    const text = printed([
      ...ordered('b1', 1, 'nip'),
      ...stopAnswered('correctness', 1, found(2), {
        fix: [1, 2],
        ignore: [],
        words: { call: [1, 2] },
      }),
    ]);
    assert.match(text, /\n {2}fixed by word: 2 call\n/);
  });

  it('prints a lens whose fixes have no word with the count of no word only', () => {
    const text = printed([
      ...ordered('b1', 1, 'nip'),
      ...stopAnswered('correctness', 1, found(1), { fix: [1], ignore: [] }),
    ]);
    assert.match(text, /\n {2}fixed by word: 1 no word\n/);
  });

  it('prints each lens its own count', () => {
    const text = printed([
      ...ordered('b1', 1, 'nip'),
      ...stopAnswered('correctness', 1, found(1), { fix: [1], ignore: [], words: { call: [1] } }),
      ...stopAnswered('acceptance', 1, found(1), {
        fix: [1],
        ignore: [],
        words: { context: [1] },
      }),
    ]);
    assert.match(
      text,
      /diff\/acceptance .*\n(?: {2}.*\n)*? {2}fixed by word: 1 context\n(?: {2}.*\n)*diff\/correctness .*\n(?: {2}.*\n)*? {2}fixed by word: 1 call\n/,
    );
  });

  it('prints no words line for a lens no person fixed a finding of: regression test', () => {
    const text = printed([
      ...ordered('b1', 1, 'nip'),
      ...attempt('b1', 'correctness', 1, blocked, { findings: kept(0, ...found(2)) }),
    ]);
    assert.match(text, /\n {2}ended: 2 open\n/);
    assert.doesNotMatch(text, /fixed by word/);
  });
});
