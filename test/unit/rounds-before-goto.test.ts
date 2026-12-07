// A route's rounds where its goto step has no attempt at all (ADR 0480): a batch that has
// not reached it counts none, for the pass and the per-run counts alike.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Event } from '../../src/schemas/events.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';

const loaded = loadRecipes({
  ...readBreweryFiles(join(import.meta.dirname, '..', '..', 'no-brewery')),
  recipes: [
    {
      path: 'recipes/checked.jsonc',
      text: recipeText(
        'checked',
        [
          brewerStep('implement', 'cellarman'),
          checkStep('green', 'test', { onFail: { goto: 'implement', maxRounds: 1 } }),
          { id: 'open', action: 'openPullRequest' },
        ],
        { testFirst: false },
      ),
    },
  ],
});
if (!loaded.valid) throw new Error(loaded.problems.join('\n'));

describe("a route's rounds where its goto step has no attempt (#1261, ADR 0480)", () => {
  const events: Event[] = [
    eventBuilders['batch.ordered']({
      batchId: '12-1',
      order: { issue: 12 },
      routeBy: '2026-10-22T13:00:00.000Z',
    }),
    recipeChosenBy.label({
      batchId: '12-1',
      recipe: 'checked',
      reason: 'label',
      source: 'label',
    }),
  ];

  it('counts none, and loops back to the goto step: regression test', () => {
    const batch = fold(events).batches.get('12-1');
    assert.ok(batch !== undefined);
    const recipe = loaded.recipes.find('checked');
    assert.equal(recipe?.rounds(batch, 'green', 'failed'), 0);
    assert.equal(recipe?.loopBack(batch, 'green', 'failed'), 'implement');
  });
});
