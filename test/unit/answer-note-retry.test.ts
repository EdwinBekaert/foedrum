// The note of a choice of proposals (ADR 0908a, amended) stays with the step after the choice when
// that step is retried or answered, and ends with its round. Through decide and the fold; no process
// starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { answerNoteOf } from '../../src/brewers/attempt-plan.ts';
import { type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { LearningProposal } from '../../src/schemas/learning-list.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { stuckAtEvents } from '../helpers/stuck-events.ts';

const at = '2026-10-15T12:00:00.000Z';
const note = 'Take the first, and say why in the ADR';
const proposed: LearningProposal[] = [
  {
    id: 'poll-needs-a-deadline',
    kind: 'rule',
    ruleKind: 'semantic',
    text: 'A poll names its deadline',
    scope: 'src/engine',
    recipe: 'nip',
    target: 'brewery',
    change: 'new',
    replaces: [],
    sources: [{ batch: '908-1', step: 'taste', attempt: 1 }],
  },
];
const question = learningQuestion(proposed).q;
const context: Context = {
  now: new Date(at),
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    learn: fakeRecipe({ steps: ['crop', 'act'], proposes: ['crop'], pullRequests: [] }),
  }),
};
const stuck = stuckAtEvents('learn', {
  kind: 'needs_input',
  stepId: 'crop',
  questions: [learningQuestion(proposed)],
});
const ref = { batchId: '100-1', stepId: 'act' };

/** The batch after the choice with `note`, then `after` the step after it started once. */
const batchAfter = (after: Event[]) => {
  const decision = decide(
    fold(stuck),
    {
      kind: 'answer',
      batchId: '100-1',
      by: 'octocat',
      via: 'terminal',
      answers: [{ q: question, answer: '1' }],
      note,
    },
    context,
  );
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  const chosen = decision.kind === 'accepted' ? decision.events : [];
  const batch = fold([
    ...stuck,
    ...chosen,
    eventBuilders['step.started']({ ...ref, attempt: 1, at }),
    ...after,
  ]).batches.get('100-1');
  assert.ok(batch !== undefined);
  return batch;
};
const scheduled = (attempt: number, flags: { retry?: true; answered?: true }): Event =>
  eventBuilders['step.scheduled']({ ...ref, attempt, deadlineAt: at, ...flags });

describe('answerNoteOf: the step after a proposal choice, scheduled again', () => {
  it('gives a retry of the attempt after the choice the note, and no longer the first attempt', () => {
    const batch = batchAfter([scheduled(2, { retry: true })]);
    assert.ok(answerNoteOf(batch, { ...ref, attempt: 2 })?.text.includes(note));
    assert.equal(answerNoteOf(batch, { ...ref, attempt: 1 }), undefined);
  });

  it('gives an answered attempt of the step after the choice the note', () => {
    const batch = batchAfter([scheduled(2, { answered: true })]);
    assert.ok(answerNoteOf(batch, { ...ref, attempt: 2 })?.text.includes(note));
  });

  it('gives a retry of a retry the note', () => {
    const batch = batchAfter([scheduled(2, { retry: true }), scheduled(3, { retry: true })]);
    assert.ok(answerNoteOf(batch, { ...ref, attempt: 3 })?.text.includes(note));
  });

  it('gives a new round of the step, which neither a retry nor an answer starts, nothing', () => {
    const batch = batchAfter([scheduled(2, {})]);
    assert.equal(answerNoteOf(batch, { ...ref, attempt: 2 }), undefined);
  });

  it('gives a retry of a later round of the step nothing', () => {
    const batch = batchAfter([scheduled(2, {}), scheduled(3, { retry: true })]);
    assert.equal(answerNoteOf(batch, { ...ref, attempt: 3 }), undefined);
  });

  it('gives an answered attempt of a later round of the step nothing', () => {
    const batch = batchAfter([scheduled(2, {}), scheduled(3, { answered: true })]);
    assert.equal(answerNoteOf(batch, { ...ref, attempt: 3 }), undefined);
  });

  it('gives a retry of another step nothing', () => {
    const other = { ...ref, stepId: 'other' };
    const batch = batchAfter([
      eventBuilders['step.scheduled']({ ...other, attempt: 1, deadlineAt: at }),
      eventBuilders['step.scheduled']({ ...other, attempt: 2, deadlineAt: at, retry: true }),
    ]);
    assert.equal(answerNoteOf(batch, { ...other, attempt: 2 }), undefined);
  });
});
