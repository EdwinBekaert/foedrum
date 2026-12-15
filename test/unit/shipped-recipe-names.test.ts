// The shipped recipe that was named nip is named pint, a recipe follows what a change can reach and
// not its size (ADR 0366), and a test of a brewer finds the brewer by its file, never through a
// recipe's step. A sample recipe a test writes under a name of its own stays as it is.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, it } from 'node:test';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { parseJsonc } from '../../src/formats/jsonc.ts';
import { recipeText } from '../helpers/brewery-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { shippedBrewer } from '../helpers/shipped-brewer.ts';

const noFiles = readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery'));
const recipesFolder = join(FOEDRUM_DEFAULTS, 'recipes');
const brewersFolder = join(FOEDRUM_DEFAULTS, 'brewers');

describe('the shipped recipe pint', () => {
  it('is the file defaults/recipes/pint.jsonc, named pint', () => {
    const text = readFileSync(join(recipesFolder, 'pint.jsonc'), 'utf8');
    const read = parseJsonc(text) as { name?: string };
    assert.equal(read.name, 'pint');
  });

  it('loads from a Brewery with no recipe of its own, with the steps and the Tasters it had as nip', () => {
    const loaded = loadRecipes(noFiles);
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const pint = loaded.recipes.find('pint');
    assert.ok(pint !== undefined, 'the defaults ship no recipe pint');
    assert.equal(pint.type, 'brew');
    assert.deepEqual(pint.steps.slice(0, 4), ['survey', 'survey-check', 'map', 'gauge']);
    assert.deepEqual(pint.children('taste'), [
      'correctness',
      'acceptance',
      'security',
      'design-conformance',
    ]);
    assert.ok(loaded.defaults.includes('defaults/recipes/pint.jsonc'), loaded.defaults.join(', '));
  });

  it('is offered as a choice with its three lines of guidance, in place of nip', () => {
    const loaded = loadRecipes(noFiles);
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const offered = loaded.brewers.find('mash-in', 'innkeep')?.choices ?? [];
    const pint = offered.find(({ name }) => name === 'pint');
    assert.ok(pint?.guidance !== undefined, offered.map(({ name }) => name).join(', '));
    assert.match(pint.guidance.chooseWhen, /\S{3}/);
    assert.match(pint.guidance.notWhen, /\S{3}/);
    assert.match(pint.guidance.bestUsed, /\S{3}/);
  });
});

describe('a recipe a test writes under the name nip (a sample name, not the shipped recipe)', () => {
  it("loads beside the shipped recipes as the Brewery's own recipe: regression test", () => {
    const text = recipeText(
      'nip',
      [brewerStep('implement', 'cellarman'), { action: 'openPullRequest' }],
      { testFirst: false },
    );
    const loaded = loadRecipes({ ...noFiles, recipes: [{ path: 'recipes/nip.jsonc', text }] });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    assert.deepEqual(loaded.recipes.find('nip')?.steps, ['implement', 'open-pull-request']);
    // The shipped recipes load beside it, as they did.
    assert.ok(loaded.recipes.find('deep-brew') !== undefined, 'deep-brew is gone');
  });
});

describe("the recipes the shipped models.jsonc's tasted entries name", () => {
  it('are shipped recipes: regression test', () => {
    const shipped = new Set(readdirSync(recipesFolder).map((file) => basename(file, '.jsonc')));
    const models = parseJsonc(
      readFileSync(join(FOEDRUM_DEFAULTS, 'models.jsonc'), 'utf8'),
    ) as Record<string, { tasted?: { recipe: string }[] }>;
    const named = Object.values(models).flatMap(({ tasted = [] }) =>
      tasted.map(({ recipe }) => recipe),
    );
    assert.ok(named.length > 0, 'the shipped models.jsonc has no tasted entry');
    for (const recipe of named) {
      assert.ok(shipped.has(recipe), `${recipe} is no shipped recipe: ${[...shipped].join(', ')}`);
    }
  });
});

describe('shippedBrewer, the finder of a test of a brewer', () => {
  const files = readdirSync(brewersFolder).filter((file) => file.endsWith('.md'));

  it('finds every shipped brewer by its file name, whatever recipe names it in a step', () => {
    assert.ok(files.length > 0, 'the defaults ship no brewer');
    for (const file of files) {
      const name = basename(file, '.md');
      assert.equal(shippedBrewer(name).brewer.name, name, file);
    }
  });

  it("gives the brewer's instructions as its file wrote them", () => {
    const { instructions } = shippedBrewer('cellarman');
    assert.match(instructions, /Keep the older tests/);
    assert.doesNotMatch(instructions, /^---/);
  });

  it('refuses a brewer the defaults do not ship, naming it', () => {
    assert.throws(() => shippedBrewer('no-such-brewer'), /no-such-brewer/);
  });
});
