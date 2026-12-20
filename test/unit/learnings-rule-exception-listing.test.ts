// The rules the `learnings` input lists show a rule's `doNotApplyWhen`, so a cropper sees which rule
// already has an exception before it proposes one (#2061). Recorded events folded, no process.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { type BaseRule, learningsInput } from '../../src/engine/learnings.ts';
import { WHY } from '../helpers/rule-why.ts';

const held = (id: string, more: Partial<BaseRule['rule']> = {}): BaseRule => ({
  layer: 'brewery',
  body: `${id} body`,
  rule: {
    id,
    scope: {},
    kind: 'semantic',
    source: 'a review',
    ...WHY,
    created: '2026-01-01',
    status: 'active',
    ...more,
  },
});

const listing = (rules: BaseRule[]): string[] =>
  learningsInput(fold([]), rules)
    .text.split('\n')
    .filter((line) => line.startsWith('- '));

describe('the learnings input: the exception of a listed rule (#2061)', () => {
  it('shows the sentence and the case of a rule that has an exception, on its line, and none for a rule without', () => {
    const lines = listing([
      held('poll-rule', {
        doNotApplyWhen: { when: 'a fake stands in\nfor the clock', case: 'batch 3-1' },
      }),
      held('retry-rule'),
    ]);
    assert.deepEqual(lines, [
      '- poll-rule: poll-rule body Do not apply when: a fake stands in for the clock (case: batch 3-1)',
      '- retry-rule: retry-rule body',
    ]);
  });
});
