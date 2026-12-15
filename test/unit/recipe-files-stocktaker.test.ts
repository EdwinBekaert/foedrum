// The lens a Stocktaker's step names (ADR 0143): one lens of lenses/code/, which its step gives
// the brewer as the input `lens`.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type BreweryFiles,
  type LoadedRecipes,
  loadRecipes,
} from '../../src/engine/recipe-files.ts';
import { brewerText, recipeText, writerFile } from '../helpers/brewery-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

describe("loadRecipes: a Stocktaker's step names one code/ lens", () => {
  const stocktaking = { output: { doc: 'stock.md', schema: 'stocktaking' } };
  const lenses = ['code/security', 'code/dead-code', 'diff/security'].map((name) => ({
    path: `defaults/lenses/${name}.md`,
    text: `Look for ${name}.`,
  }));
  // A step before it commits, so a diff/ lens is in the folder the recipe's order asks for.
  const files = (
    stocktaker: Record<string, unknown>,
    step: Record<string, unknown>,
  ): BreweryFiles => ({
    recipes: [
      {
        path: 'recipes/amber.jsonc',
        text: recipeText(
          'amber',
          [
            brewerStep(undefined, 'cellarman'),
            brewerStep('stock', 'stocktaker', step),
            { action: 'openPullRequest' },
          ],
          { testFirst: false },
        ),
      },
    ],
    brewers: [
      writerFile('cellarman'),
      { path: 'brewers/stocktaker.md', text: brewerText('stocktaker', stocktaker) },
    ],
    defaults: { lenses },
  });
  const problemsOf = (found: LoadedRecipes): readonly string[] => {
    assert.equal(found.valid, false, 'the files should not load');
    return found.valid ? [] : found.problems;
  };
  const loads = (found: LoadedRecipes) =>
    assert.ok(found.valid, found.valid ? '' : found.problems.join('\n'));

  it('loads with a code/ lens, the control of the refusals below', () => {
    loads(loadRecipes(files(stocktaking, { lens: 'code/security' })));
  });

  it('refuses a step with no lens, naming the step, the Stocktaker and the folder', () => {
    assert.deepEqual(problemsOf(loadRecipes(files(stocktaking, {}))), [
      'recipes/amber.jsonc: step "stock" has the Stocktaker "stocktaker" and no "lens": name the code/ lens it reads the code through (ADR 0143)',
    ]);
  });

  it('refuses a diff/ lens, though the lens file exists and a step before it commits', () => {
    assert.deepEqual(problemsOf(loadRecipes(files(stocktaking, { lens: 'diff/security' }))), [
      'recipes/amber.jsonc: step "stock" names the lens "diff/security" for the Stocktaker "stocktaker", which reads through a lens of lenses/code/ (ADR 0143)',
    ]);
  });

  it('refuses several lenses together, which only a Taster reads', () => {
    const several = { lenses: ['code/security', 'code/dead-code'] };
    assert.deepEqual(problemsOf(loadRecipes(files(stocktaking, several))), [
      'recipes/amber.jsonc: step "stock" has "lenses", but its brewer "stocktaker" is no Taster: a lens step\'s brewer answers with the out doc schema "tasting" (ADR 0161, ADR 0220)',
      'recipes/amber.jsonc: step "stock" has the Stocktaker "stocktaker" and no "lens": name the code/ lens it reads the code through (ADR 0143)',
    ]);
  });

  it('refuses a brewer that has the input lens already, which its step would give twice', () => {
    const own = { ...stocktaking, inputs: [{ name: 'lens', from: 'order' }] };
    assert.deepEqual(problemsOf(loadRecipes(files(own, { lens: 'code/security' }))), [
      'recipes/amber.jsonc: step "stock" gives the Stocktaker "stocktaker" its lens as the input "lens", which the brewer has already (ADR 0161)',
    ]);
  });
});
