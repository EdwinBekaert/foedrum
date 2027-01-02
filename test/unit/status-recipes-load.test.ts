// `foedrum status` loads the Brewery's recipes once for a listing, however many rows ask them:
// a load reads the Brewery's files from disk.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatOrderStatus, formatStatus } from '../../src/cli/status.ts';
import { fold } from '../../src/engine/fold.ts';
import type { Recipes } from '../../src/engine/recipes.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipes } from '../helpers/fake-recipes.ts';

const BASE = '3'.repeat(40);

const state = fold(
  ['12-1', '13-1'].flatMap((batchId, at) => [
    eventBuilders['batch.ordered']({ batchId, order: { issue: 12 + at, repo: 'acme/web' } }),
    recipeChosenBy.label({ batchId, recipe: 'stout', base: BASE, projectFiles: true }),
    eventBuilders['step.scheduled']({ batchId }),
  ]),
);

/** Recipes that cannot read the files of any batch, and how often they were loaded. */
const counted = () => {
  let loads = 0;
  const recipes = (): Recipes => {
    loads++;
    return { ...fakeRecipes({}), projectFiles: () => true, unreadOwn: () => 'no such clone' };
  };
  return { recipes, loads: () => loads };
};

const waits = /waits: its files at 3{40} cannot be read \(no such clone\)/g;

describe('the recipes of one status listing', () => {
  it('are loaded once for every row of the board', () => {
    const { recipes, loads } = counted();

    const board = formatStatus(
      state,
      [],
      new Map(),
      [],
      undefined,
      undefined,
      undefined,
      false,
      recipes,
    );

    assert.equal(board.match(waits)?.length, 2);
    assert.equal(loads(), 1);
  });

  it("are loaded once for every row of an order's board", () => {
    const { recipes, loads } = counted();

    const board = formatOrderStatus(state, [...state.batches.values()], new Map(), recipes);

    assert.equal(board.match(waits)?.length, 2);
    assert.equal(loads(), 1);
  });
});
