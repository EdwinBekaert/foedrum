// The recipe a Taster's attempt was scheduled under says which step its findings on the Gauger's
// tests go back to (ADR 0528, ADR 0310).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { gaugerInRecipe } from '../../src/engine/guard-refusal.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

describe('gaugerInRecipe (ADR 0528)', () => {
  it('names the proven step of the recipe the attempt was scheduled under', () => {
    assert.equal(gaugerInRecipe(loaded.recipes, 'deep-brew', 'taste'), 'gauge');
  });

  it('is none for an attempt that names no recipe', () => {
    assert.equal(gaugerInRecipe(loaded.recipes, undefined, 'taste'), undefined);
  });

  it('is none when the Brewery has no recipe of that name any more', () => {
    assert.equal(gaugerInRecipe(loaded.recipes, 'no-such-recipe', 'taste'), undefined);
  });
});
