// How an option shows the scope of a rule that holds everywhere. Pure: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import { cite, proposalOf, WHY_SHOWN } from '../helpers/learning-store.ts';

describe('learningQuestion: a rule whose scope names no part (ADR 1190a)', () => {
  it('shows the repository and that the rule holds everywhere, not an empty scope', () => {
    const rule = proposalOf('wide', 'A poll names its deadline', [cite('b1')], { scope: {} });
    assert.equal(
      learningQuestion([rule]).options[0],
      `1. rule: A poll names its deadline (brewery: everywhere) ${WHY_SHOWN}`,
    );
  });

  it('keeps the empty scope in the stored lesson, as the rule wrote it', () => {
    const rule = proposalOf('wide', 'A poll names its deadline', [cite('b1')], { scope: {} });
    const [lesson] = learningQuestion([rule]).lessons ?? [];
    assert.ok(lesson !== undefined && 'scope' in lesson, JSON.stringify(lesson));
    assert.deepEqual(lesson.scope, {});
  });
});
