// A list asked at once because every source of its rules ran in another repository than the learning
// batch's ran no proof, so it never says that a proof of a single run may be luck. Folded events and
// decide; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import { learningQuestion } from '../../src/engine/learning-list.ts';
import type { Event } from '../../src/schemas/events.ts';
import type { Proposed } from '../../src/schemas/learning-list.ts';
import { attemptReadEvent, eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { WHY } from '../helpers/rule-why.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const atNow = now.toISOString();
const sha = 'c'.repeat(40);

const learn = fakeRecipe({
  steps: ['crop', 'prove', 'act'],
  proposes: ['crop'],
  proves: { prove: 'crop' },
  pullRequests: [],
});
const context = (lessonRepeats: number): Context => ({
  now,
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({ learn }),
  lessonRepeats,
});

/** A finished attempt of the recipe nip, in the worktree of acme/api, that a rule may cite. */
const elsewhere: Event[] = (() => {
  const ref = { batchId: '910-1', stepId: 'taste', attempt: 1 };
  return [
    eventBuilders['batch.ordered']({ batchId: '910-1', order: { issue: 910 } }),
    recipeChosenBy.label({ batchId: '910-1', recipe: 'nip', reason: 'label' }),
    eventBuilders['step.scheduled'](ref),
    eventBuilders['step.started']({
      ...ref,
      at: atNow,
      worktree: { repo: 'acme/api', path: 'work/910-1', branch: 'foedrum/910-1', commit: sha },
    }),
    attemptReadEvent({ ...ref, at: atNow }),
    eventBuilders['step.finished']({ ...ref, at: atNow }),
  ];
})();

/** The learning batch b1, a claimed issue of acme/web, with its `crop` started. */
const cropping: Event[] = [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100, repo: 'acme/web' } }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'learn', reason: 'label' }),
  eventBuilders['step.scheduled']({ batchId: 'b1', stepId: 'crop', attempt: 1 }),
  eventBuilders['step.started']({ batchId: 'b1', stepId: 'crop', attempt: 1, at: atNow }),
];

const proposals: Proposed[] = [
  {
    id: 'there',
    kind: 'rule',
    text: 'there text',
    repo: 'brewery',
    scope: { globs: ['src/**'] },
    ruleKind: 'semantic',
    recipe: 'nip',
    ...WHY,
    sources: [{ batch: '910-1', step: 'taste', attempt: 1 }],
  },
];

const cropEnds: Command = {
  kind: 'finish',
  batchId: 'b1',
  stepId: 'crop',
  attempt: 1,
  ending: { kind: 'needs_input', questions: [learningQuestion(proposals)] },
};

describe('decide: a list asked with no proof run says nothing of luck', () => {
  const askedAt = (lessonRepeats: number) => {
    const decision = decide(fold([...elsewhere, ...cropping]), cropEnds, context(lessonRepeats));
    assert.ok(decision.kind === 'accepted', JSON.stringify(decision));
    const stuck = decision.events.find((event) => event.type === 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(decision.events));
    assert.ok(stuck.reason.kind === 'needs_input', JSON.stringify(stuck.reason));
    const [question] = stuck.reason.questions;
    assert.ok(question !== undefined, JSON.stringify(stuck.reason));
    return question;
  };

  it('marks the option and leaves out the line about a single run, at a setting of 1', () => {
    const question = askedAt(1);
    assert.match(question.options[0] ?? '', /proof: no provable source$/);
    assert.doesNotMatch(question.whyBlocking, /luck/);
  });

  it('marks the option and leaves out the line about a single run, at a setting of 2', () => {
    const question = askedAt(2);
    assert.match(question.options[0] ?? '', /proof: no provable source$/);
    assert.doesNotMatch(question.whyBlocking, /luck/);
  });
});
