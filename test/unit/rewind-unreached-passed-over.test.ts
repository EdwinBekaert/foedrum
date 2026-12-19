// A rewind to a step the batch never reached asks the recipe which steps run for the batch (#1935):
// a rewind schedules without `enter`, so a step the recipe passes over has no skip event yet.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Command, type Context, decide } from '../../src/engine/decide.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const noon = now.toISOString();
const inAnHour = '2026-10-15T13:00:00.000Z';
const sha = 'a'.repeat(40);
const by = { by: 'octocat', via: 'comment' } as const;
const when = 'the sub-order has no tests to write';

/** The decider's context, for a recipe of the steps and groups given and the `when` that fails. */
const contextOf = (recipe: Parameters<typeof fakeRecipe>[0]): Context => ({
  now,
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({ pint: fakeRecipe(recipe) }),
});

const ordered = eventBuilders['batch.ordered']({
  batchId: 'b1',
  order: { issue: 100 },
  routeBy: '2026-12-31T00:00:00.000Z',
});
const chosen = recipeChosenBy.label({ batchId: 'b1', recipe: 'pint', reason: 'feature label' });

const implemented: Event[] = [
  eventBuilders['step.scheduled']({
    batchId: 'b1',
    stepId: 'implement',
    attempt: 1,
    deadlineAt: inAnHour,
  }),
  eventBuilders['step.started']({ at: noon, batchId: 'b1', stepId: 'implement', attempt: 1 }),
  eventBuilders['step.finished']({
    at: noon,
    batchId: 'b1',
    stepId: 'implement',
    attempt: 1,
    outcome: { kind: 'succeeded', output: null },
  }),
];

const stuck = eventBuilders['batch.stuck']({
  at: noon,
  batchId: 'b1',
  reason: { kind: 'deadline_passed', stepId: 'implement', deadlineAt: inAnHour },
  options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
  remindAt: '2026-10-17T12:00:00.000Z',
});

const rewindTo = (toStepId: string): Command => ({
  kind: 'rewind',
  batchId: 'b1',
  toStepId,
  shas: { 'acme/api': sha },
  ...by,
});

const scheduled = (stepId: string) =>
  eventBuilders['step.scheduled']({ batchId: 'b1', stepId, attempt: 1, deadlineAt: inAnHour });

const rewound = (toStepId: string) =>
  eventBuilders['batch.rewound']({ batchId: 'b1', toStepId, ...by, shas: { 'acme/api': sha } });

/** What the decider answers to a rewind of the batch after implement, under `context`. */
const answerTo = (context: Context, toStepId: string) =>
  decide(fold([ordered, chosen, ...implemented, stuck]), rewindTo(toStepId), context);

describe('decide rewind to a step the recipe passes over for the batch (#1935)', () => {
  const never = (stepId: string) => ({
    kind: 'refused',
    reason: `step ${stepId} of batch b1 was never scheduled`,
  });

  it('refuses a step the batch never reached whose `when` is false', () => {
    const context = contextOf({ steps: ['implement', 'review', 'wrap'], skips: { review: when } });
    assert.deepStrictEqual(answerTo(context, 'review'), never('review'));
  });

  it('refuses a child of a group the batch never reached whose `when` is false', () => {
    const context = contextOf({
      steps: ['implement', 'taste', 'wrap'],
      groups: { taste: ['taste-a', 'taste-b'] },
      skips: { taste: when },
    });
    assert.deepStrictEqual(answerTo(context, 'taste-b'), never('taste-b'));
  });

  it('refuses a step only a route sends the batch to, which the line passes over', () => {
    const context = contextOf({
      steps: ['implement', 'fix', 'wrap'],
      skips: { fix: 'it runs only when a route sends the batch to it' },
    });
    assert.deepStrictEqual(answerTo(context, 'fix'), never('fix'));
  });

  it('goes past a step before the target whose `when` is false, as finished', () => {
    const context = contextOf({ steps: ['implement', 'review', 'wrap'], skips: { review: when } });
    assert.deepStrictEqual(answerTo(context, 'wrap'), {
      kind: 'accepted',
      events: [rewound('wrap'), scheduled('wrap')],
    });
  });

  it('goes past a group before the target whose `when` is false, as finished', () => {
    const context = contextOf({
      steps: ['implement', 'taste', 'wrap'],
      groups: { taste: ['taste-a', 'taste-b'] },
      skips: { taste: when },
    });
    assert.deepStrictEqual(answerTo(context, 'wrap'), {
      kind: 'accepted',
      events: [rewound('wrap'), scheduled('wrap')],
    });
  });
});
