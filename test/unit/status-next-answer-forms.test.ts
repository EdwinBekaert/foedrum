// The `Next:` line of a needs_input stop gives the answer forms its Options list gives (#1756): the
// numbers to accept or none at a stop of proposals, the recipe at a recipe choice. Rendered through
// `renderStatus`; the question stop's own line is pinned in status-comment.test.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Batch } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { proposalOf } from '../helpers/learning-store.ts';

const at = '2026-10-18T09:00:00.000Z';
const source = { batch: '7-1', step: 'taste', attempt: 1 };
const proposals = [
  proposalOf('poll-needs-a-deadline', 'A poll names its deadline', [source]),
  proposalOf('name-the-stub', 'A stub throws not implemented', [source]),
];
const choice = {
  q: 'Which recipe brews this?',
  options: ['pint', 'stout'],
  recommended: 'pint',
  whyBlocking: 'the order names none',
};

const stoppedAt = (reason: StuckReason): Batch => ({
  id: '7-1',
  issue: 7,
  recipe: { name: 'nip', reason: 'label', source: 'label' },
  lane: { kind: 'stuck', reason, options: ['answer', 'cancel'], remindAt: at },
  steps: new Map(),
  rewinds: [],
});
const nextOf = (batch: Batch): string =>
  renderStatus(batch, ['crop'])
    .split('\n')
    .find((line) => line.startsWith('Next:')) ?? '';

describe('the Next line of a stop of proposals (#1756)', () => {
  const next = nextOf(
    stoppedAt({ kind: 'needs_input', stepId: 'crop', questions: [learningQuestion(proposals)] }),
  );

  it('gives the numbers to accept, with the note, as the options list does', () => {
    assert.match(next, /foedrum answer \S+ 1,3 \[--note "<text>"\]/, next);
  });

  it('gives none as the other way to answer', () => {
    assert.match(next, /foedrum answer \S+ none \[--note "<text>"\]/, next);
  });

  it('gives no quoted answer, which a list of numbers is not', () => {
    assert.doesNotMatch(next, /<answer/, next);
  });
});

describe('the Next line of a recipe choice (#1756)', () => {
  const next = nextOf(
    stoppedAt({ kind: 'needs_input', stepId: 'crop', questions: [choice], choosesRecipe: true }),
  );

  it('gives the recipe to choose, as the options list does, with no note', () => {
    assert.match(next, /foedrum answer \S+ "<recipe>"/, next);
    assert.doesNotMatch(next, /--note/, next);
  });

  it('gives no numbered answer', () => {
    assert.doesNotMatch(next, /<answer/, next);
  });
});

describe('the Next line of a stop of questions', () => {
  it('still says the answers in order: regression test', () => {
    const next = nextOf(stoppedAt({ kind: 'needs_input', stepId: 'crop', questions: [choice] }));
    assert.match(next, /foedrum answer \S+ <answer 1>/, next);
  });
});
