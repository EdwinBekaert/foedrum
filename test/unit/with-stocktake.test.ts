// The report step's attempts go to the stocktake action and the effects it called for to its target
// (#1888); every other action, a push of the pull request step among them, keeps its own.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DriverActions } from '../../src/engine/driver.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { fold } from '../../src/engine/fold.ts';
import { withStocktake } from '../../src/engine/rack.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';

const recipes = fakeRecipes({
  stocktake: fakeRecipe({
    steps: ['report'],
    actions: { report: 'writeReport' },
    pullRequests: [],
  }),
  ale: fakeRecipe({ steps: ['open'], actions: { open: 'openPullRequest' }, pullRequests: [] }),
});

/** An action that answers with its own name, and notes which effects it was asked to apply. */
const fake = (name: string) => {
  const applied: string[] = [];
  const actions: DriverActions = {
    due: (_state, ref) => [{ ...ref, effect: `${name}.commit` }],
    target: {
      find: async () => undefined,
      apply: async (key) => {
        applied.push(key);
        return name;
      },
    },
    ending: () => ({ kind: 'succeeded', output: name }),
  };
  return { actions, applied };
};

const attempt = (batchId: string, issue: number, recipe: string, stepId: string): Event[] => [
  eventBuilders['batch.ordered']({ batchId, order: { issue } }),
  recipeChosenBy.label({ batchId, recipe, reason: 'label' }),
  eventBuilders['step.scheduled']({ batchId, stepId }),
  eventBuilders['step.started']({ batchId, stepId }),
];

const state = fold([
  ...attempt('1-1', 1, 'stocktake', 'report'),
  ...attempt('2-1', 2, 'ale', 'open'),
]);
const report = { batchId: '1-1', stepId: 'report', attempt: 1 };
const open = { batchId: '2-1', stepId: 'open', attempt: 1 };

describe('withStocktake (#1888)', () => {
  it('sends the attempt of a writeReport step to the stocktake action, for its effects and its ending', () => {
    const actions = withStocktake(recipes, fake('stocktake').actions, fake('others').actions);
    assert.deepEqual(
      actions.due(state, report).map(({ effect }) => effect),
      ['stocktake.commit'],
    );
    assert.deepEqual(actions.ending(state, report), { kind: 'succeeded', output: 'stocktake' });
  });

  it('sends the attempt of any other step to the actions it had before', () => {
    const actions = withStocktake(recipes, fake('stocktake').actions, fake('others').actions);
    assert.deepEqual(actions.ending(state, open), { kind: 'succeeded', output: 'others' });
    assert.deepEqual(
      actions.due(state, open).map(({ effect }) => effect),
      ['others.commit'],
    );
  });

  it('applies the effects of the stocktake action by its target, and keeps the others with theirs', async () => {
    const stocktake = fake('stocktake');
    const others = fake('others');
    const actions = withStocktake(recipes, stocktake.actions, others.actions);
    const mine = effectKey.encode({ ...report, effect: 'stocktake.push' });
    const theirs = effectKey.encode({ ...open, effect: 'push' });
    const archived = effectKey.encode({ batchId: '3-1', effect: 'rack.archive' });
    assert.equal(await actions.target.apply(mine), 'stocktake');
    assert.equal(await actions.target.apply(theirs), 'others');
    assert.equal(await actions.target.apply(archived), 'others');
    assert.deepEqual([stocktake.applied, others.applied], [[mine], [theirs, archived]]);
  });
});
