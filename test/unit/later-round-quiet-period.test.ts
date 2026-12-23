// How long the newest push to a reviewed pull request must have been quiet before serve starts the
// later round: the guest-tasting recipe's `laterRoundAfter`, 15 minutes when it has none. Pure: the
// recipes as files, no process.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { quietPeriodMs } from '../../src/engine/later-rounds.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import type { Recipe } from '../../src/engine/recipes.ts';

const NAME = 'guest-tasting';
const shipped = () => readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

const recipeOf = (files: ReturnType<typeof shipped>): Recipe => {
  const result = loadRecipes(files);
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result.recipes.find(NAME) ?? assert.fail('no recipe guest-tasting');
};

describe('the quiet period of a later round of a guest tasting', () => {
  it('is 15 minutes for the guest-tasting recipe Foedrum ships, which sets none', () => {
    assert.equal(quietPeriodMs(recipeOf(shipped())), 15 * 60_000);
  });

  it('is the recipe’s laterRoundAfter when a Brewery’s guest-tasting sets one', () => {
    const files = shipped();
    const found = files.defaults?.recipes?.find(({ path }) =>
      path.endsWith('/guest-tasting.jsonc'),
    );
    const text = found !== undefined && 'text' in found ? found.text : undefined;
    if (text === undefined || !text.includes('"guest": true,')) {
      return assert.fail('the shipped recipe is not readable');
    }
    const own = {
      path: 'recipes/guest-tasting.jsonc',
      text: text.replace('"guest": true,', '"guest": true,\n  "laterRoundAfter": "45m",'),
    };
    assert.equal(quietPeriodMs(recipeOf({ ...files, recipes: [own] })), 45 * 60_000);
  });

  it('is refused on a recipe that says guest: false, as on one that says nothing of it', () => {
    const files = shipped();
    const found = files.defaults?.recipes?.find(({ path }) => path.endsWith('/pint.jsonc'));
    const text = found !== undefined && 'text' in found ? found.text : undefined;
    if (text === undefined || !text.includes('"name": "pint",')) {
      return assert.fail('the shipped recipe is not readable');
    }
    const own = {
      path: 'recipes/pint.jsonc',
      text: text.replace(
        '"name": "pint",',
        '"name": "pint",\n  "guest": false,\n  "laterRoundAfter": "45m",',
      ),
    };
    const result = loadRecipes({ ...files, recipes: [own] });
    assert.ok(!result.valid, 'the recipe loaded');
    assert.match(
      result.problems.join('\n'),
      /recipes\/pint\.jsonc: [^\n]*laterRoundAfter[^\n]*guest|recipes\/pint\.jsonc: [^\n]*guest[^\n]*laterRoundAfter/,
    );
  });

  it('is refused on a recipe without guest: true, whose laterRoundAfter nothing reads', () => {
    const files = shipped();
    const found = files.defaults?.recipes?.find(({ path }) => path.endsWith('/pint.jsonc'));
    const text = found !== undefined && 'text' in found ? found.text : undefined;
    if (text === undefined || !text.includes('"name": "pint",')) {
      return assert.fail('the shipped recipe is not readable');
    }
    const own = {
      path: 'recipes/pint.jsonc',
      text: text.replace('"name": "pint",', '"name": "pint",\n  "laterRoundAfter": "45m",'),
    };
    const result = loadRecipes({ ...files, recipes: [own] });
    assert.ok(!result.valid, 'the recipe loaded');
    assert.match(result.problems.join('\n'), /recipes\/pint\.jsonc: [^\n]*laterRoundAfter/);
    assert.match(
      result.problems.join('\n'),
      /laterRoundAfter[^\n]*guest|guest[^\n]*laterRoundAfter/,
    );
  });
});
