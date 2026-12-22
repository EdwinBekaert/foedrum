// Both brewer steps of the default recipe pilot-batch take the house-yeast rules of every file,
// and their brewer files say to follow them.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';

const loaded = loadRecipes(readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')));
assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));

describe('the house yeast of pilot-batch (#1981)', () => {
  for (const id of ['formulate', 'trial']) {
    it(`gives ${id} the rules of every file, and its brewer file names them`, () => {
      const found = loaded.brewers.find('pilot-batch', id);
      assert.equal(found?.brewer.houseYeast, 'everywhere');
      assert.ok(found.instructions.includes('{houseYeast}'));
    });
  }
});
