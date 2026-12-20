// An exception is never offered for one batch's dismissal, whatever `lessonRepeats` the Brewery sets
// (#2061): the check counts at least two batches for it, as a rule counts `lessonRepeats`. Pure:
// plain facts in, the kept and the refused proposals out.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkProposals, type LessonFacts } from '../../src/engine/learning-list.ts';
import type { Proposed } from '../../src/schemas/learning-list.ts';

const cite = (batch: string) => ({ batch, step: 'taste', attempt: 1 });

const facts: LessonFacts = {
  batches: ['b1', 'b2', 'b3'].map((id) => ({ id, signed: false })),
  rejected: [],
};

const exception = (id: string, batches: readonly string[]): Proposed =>
  ({
    id,
    kind: 'exception',
    text: 'a fake stands in for the clock',
    repo: 'brewery',
    rule: 'poll-rule',
    case: 'batches b1 and b2',
    sources: batches.map(cite),
  }) as unknown as Proposed;

const rule = (id: string, batches: readonly string[]): Proposed =>
  ({
    id,
    kind: 'rule',
    text: `${id} text`,
    because: 'a reason',
    repo: 'brewery',
    scope: {},
    ruleKind: 'semantic',
    recipe: 'stout',
    sources: batches.map(cite),
  }) as Proposed;

describe('checkProposals: an exception counts at least two batches (#2061)', () => {
  it('refuses an exception that one batch cites at a lessonRepeats of 1, and keeps the rule it sits beside', () => {
    const result = checkProposals(
      [exception('only-one', ['b1']), rule('single', ['b1'])],
      facts,
      1,
    );
    assert.deepEqual(
      result.refused.map(({ id }) => id),
      ['only-one'],
    );
    assert.deepEqual(
      result.kept.map(({ id }) => id),
      ['single'],
    );
  });

  it('keeps an exception that two batches cite at a lessonRepeats of 1', () => {
    const result = checkProposals([exception('two', ['b1', 'b2'])], facts, 1);
    assert.deepEqual(
      result.kept.map(({ id }) => id),
      ['two'],
    );
  });

  it('holds an exception to a lessonRepeats of 3 when that is more than two', () => {
    const result = checkProposals([exception('two', ['b1', 'b2'])], facts, 3);
    assert.deepEqual(
      result.refused.map(({ id }) => id),
      ['two'],
    );
  });
});
