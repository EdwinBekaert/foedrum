import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import type { Event } from '../../src/schemas/events.ts';

const ordered: Event = {
  type: 'batch.ordered',
  batchId: 'b1',
  order: { issue: 100 },
  routeBy: '2026-12-31T00:00:00.000Z',
};

const chosen = (recipe: string, more: Record<string, unknown> = {}): Event =>
  ({
    type: 'batch.recipe_chosen',
    batchId: 'b1',
    recipe,
    reason: 'chosen',
    source: 'human',
    by: 'ann',
    via: 'terminal',
    ...more,
  }) as Event;

const recipeAfter = (...events: Event[]) => fold([ordered, ...events]).batches.get('b1')?.recipe;

describe('the step that chose the recipe stays with it (#1391)', () => {
  it("keeps the step a person's answer chose the recipe at when they choose another recipe", () => {
    const recipe = recipeAfter(chosen('pint', { askedBy: 'innkeep' }), chosen('nip'));
    assert.equal(recipe?.name, 'nip');
    assert.equal(recipe?.source === 'human' ? recipe.askedBy : 'none', 'innkeep');
  });

  it("takes the step of a later choice's own question over the earlier one", () => {
    const recipe = recipeAfter(
      chosen('pint', { askedBy: 'innkeep' }),
      chosen('nip', { askedBy: 'brew' }),
    );
    assert.equal(recipe?.source === 'human' ? recipe.askedBy : 'none', 'brew');
  });

  it('has no step when no choice before it came from a question', () => {
    const recipe = recipeAfter(chosen('pint'));
    assert.equal(recipe?.source === 'human' ? recipe.askedBy : 'none', undefined);
  });

  it('has no step when the recipe before it was a router choice', () => {
    const recipe = recipeAfter(
      {
        type: 'batch.recipe_chosen',
        batchId: 'b1',
        recipe: 'nip',
        reason: 'small',
        source: 'router',
      },
      chosen('pint'),
    );
    assert.equal(recipe?.source === 'human' ? recipe.askedBy : 'none', undefined);
  });
});
