// The brewer the default recipes have write How it works, which the line of a pull request body
// without it names (#1531). Pure: the defaults as files, no process (ADR 0021).

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { writingBrewerOf } from '../../src/engine/recipe-writer.ts';

// A Brewery with no files of its own: only Foedrum's defaults load.
const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));

const writerOf = (recipe: string): string | undefined => {
  const result = loadRecipes(noFiles);
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return writingBrewerOf(result.recipes, result.brewers, recipe);
};

describe('writingBrewerOf: the default recipes (#1531)', () => {
  it('names the Cellarman in pint, whose implement step writes the pull request', () => {
    assert.equal(writerOf('pint'), 'Cellarman');
  });

  it('names the Cellarman in deep-brew, though a Finer fines its change after him', () => {
    assert.equal(writerOf('deep-brew'), 'Cellarman');
  });

  it('names the Finer in dry-hop, whose polish writes the change', () => {
    assert.equal(writerOf('dry-hop'), 'Finer');
  });

  it('names none for a recipe the Brewery does not have', () => {
    assert.equal(writerOf('no-such-recipe'), undefined);
  });

  it('names none for a recipe with no brewer that writes code, as mash has none', () => {
    assert.equal(writerOf('mash'), undefined);
  });
});
