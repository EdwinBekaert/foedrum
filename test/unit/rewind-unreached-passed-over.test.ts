// A rewind to a step the batch never reached asks the recipe which steps run for the batch (#1935):
// a rewind schedules without `enter`, so a step the recipe passes over has no skip event yet.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Context } from '../../src/engine/decide.ts';
import { fakeRecipe, fakeRecipes, hour } from '../helpers/fake-recipes.ts';
import { answerTo, now, ranTo, rewound, scheduled } from '../helpers/rewind-command.ts';

const when = 'the sub-order has no tests to write';

/** The decider's context, for a recipe of the steps and groups given and the `when` that fails. */
const contextOf = (recipe: Parameters<typeof fakeRecipe>[0]): Context => ({
  now,
  reminderMs: 48 * hour,
  routingMs: hour,
  recipes: fakeRecipes({ pint: fakeRecipe(recipe) }),
});

/** What the decider answers to a rewind of the batch after implement, under `context`. */
const afterImplement = (context: Context, toStepId: string) =>
  answerTo(context, ranTo('implement', 'succeeded'), toStepId);

describe('decide rewind to a step the recipe passes over for the batch (#1935)', () => {
  const never = (stepId: string) => ({
    kind: 'refused',
    reason: `step ${stepId} of batch b1 was never scheduled`,
  });

  it('refuses a step the batch never reached whose `when` is false', () => {
    const context = contextOf({ steps: ['implement', 'review', 'wrap'], skips: { review: when } });
    assert.deepStrictEqual(afterImplement(context, 'review'), never('review'));
  });

  it('refuses a child of a group the batch never reached whose `when` is false', () => {
    const context = contextOf({
      steps: ['implement', 'taste', 'wrap'],
      groups: { taste: ['taste-a', 'taste-b'] },
      skips: { taste: when },
    });
    assert.deepStrictEqual(afterImplement(context, 'taste-b'), never('taste-b'));
  });

  it('refuses a step only a route sends the batch to, which the line passes over', () => {
    const context = contextOf({
      steps: ['implement', 'fix', 'wrap'],
      skips: { fix: 'it runs only when a route sends the batch to it' },
    });
    assert.deepStrictEqual(afterImplement(context, 'fix'), never('fix'));
  });

  it('goes past a step before the target whose `when` is false, as finished', () => {
    const context = contextOf({ steps: ['implement', 'review', 'wrap'], skips: { review: when } });
    assert.deepStrictEqual(afterImplement(context, 'wrap'), {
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
    assert.deepStrictEqual(afterImplement(context, 'wrap'), {
      kind: 'accepted',
      events: [rewound('wrap'), scheduled('wrap')],
    });
  });
});
