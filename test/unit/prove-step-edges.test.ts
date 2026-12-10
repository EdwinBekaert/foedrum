// The edges of a prove step (ADR 1192e) that a list of rules does not reach: a question that holds no
// list, and a list that was never asked when its last prove attempt ends. Folded events and decide;
// no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { type Step, stepKind } from '../../src/schemas/recipe.ts';
import type { Question } from '../../src/schemas/step-outcome.ts';
import { eventBuilders, proofChosenEvent, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const atNow = now.toISOString();

const context: Context = {
  now,
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({
    learn: fakeRecipe({
      steps: ['crop', 'prove', 'act'],
      proposes: ['crop'],
      proves: { prove: 'crop' },
      pullRequests: [],
    }),
  }),
};

const decided = (events: readonly Event[], command: Command): Event[] => {
  const decision = decide(fold([...events]), command, context);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  return decision.kind === 'accepted' ? [...decision.events] : [];
};

const scheduledIn = (events: readonly Event[]): string[] =>
  events.flatMap((event) =>
    event.type === 'step.scheduled' ? [`${event.stepId}#${event.attempt}`] : [],
  );

/** Batch b1 of the recipe learn, with attempt 1 of `crop` started. */
const cropping: Event[] = [
  eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 100 } }),
  recipeChosenBy.label({ batchId: 'b1', recipe: 'learn', reason: 'label' }),
  eventBuilders['step.scheduled']({ batchId: 'b1', stepId: 'crop', attempt: 1 }),
  eventBuilders['step.started']({ batchId: 'b1', stepId: 'crop', attempt: 1, at: atNow }),
];

describe('decide: a prove step and a question that holds no list (ADR 1192e)', () => {
  const plain: Question = {
    q: 'Which proposals do you accept?',
    options: ['1. rule: poll (src)', 'none'],
    recommended: 'none',
    whyBlocking: 'A person accepts what the Brewery learns',
  };

  it('asks a question without lessons or rules at once, and schedules no prove attempt', () => {
    const events = decided(cropping, {
      kind: 'finish',
      batchId: 'b1',
      stepId: 'crop',
      attempt: 1,
      ending: { kind: 'needs_input', questions: [plain] },
    });
    assert.deepStrictEqual(scheduledIn(events), []);
    const stuck = events.find((event) => event.type === 'batch.stuck');
    assert.ok(stuck?.type === 'batch.stuck', JSON.stringify(events));
    assert.deepStrictEqual(stuck.reason, {
      kind: 'needs_input',
      stepId: 'crop',
      questions: [plain],
    });
  });
});

describe('stepKind of a step that names no kind (ADR 1192e)', () => {
  it('throws, and names the step', () => {
    assert.throws(() => stepKind({ id: 'lost' } as Step), /Unknown step kind: \{"id":"lost"\}/);
  });
});

describe('decide: the end of the last prove attempt of a list that was never asked (ADR 1192e)', () => {
  it('goes on to the step after the prove step', () => {
    const ref = { batchId: 'b1', stepId: 'prove', attempt: 1 };
    const events = [
      ...cropping,
      eventBuilders['step.finished']({ batchId: 'b1', stepId: 'crop', attempt: 1, at: atNow }),
      eventBuilders['step.scheduled'](ref),
      proofChosenEvent(ref),
      eventBuilders['step.started']({ ...ref, at: atNow }),
    ];
    const ended = decided(events, {
      kind: 'finish',
      ...ref,
      ending: { kind: 'succeeded', output: null },
    });
    assert.deepStrictEqual(scheduledIn(ended), ['act#1']);
    assert.deepStrictEqual(
      ended.filter((event) => event.type === 'batch.stuck'),
      [],
    );
  });
});
