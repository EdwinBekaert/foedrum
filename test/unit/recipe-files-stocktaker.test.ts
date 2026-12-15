// The lens a Stocktaker's step names (ADR 0143): one lens of lenses/diff/, which its step gives
// the brewer as the input `lens`, wherever the step stands.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type BreweryFiles,
  type LoadedRecipes,
  loadRecipes,
} from '../../src/engine/recipe-files.ts';
import { brewerText, recipeText, writerFile } from '../helpers/brewery-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

describe("loadRecipes: a Stocktaker's step names one diff/ lens", () => {
  const stocktaking = { output: { doc: 'stock.md', schema: 'stocktaking' } };
  const lenses = ['diff/security', 'diff/necessity', 'plan/security'].map((name) => ({
    path: `defaults/lenses/${name}.md`,
    text: `Look for ${name}.`,
  }));
  // Steps that commit stand before the Stocktaker's step, or none does: a Taster's diff/ lens
  // loads in the first case and its plan/ lens in the second.
  const committing = [brewerStep(undefined, 'cellarman')];
  const files = (
    stocktaker: Record<string, unknown>,
    step: Record<string, unknown>,
    before: readonly unknown[] = committing,
  ): BreweryFiles => ({
    recipes: [
      {
        path: 'recipes/amber.jsonc',
        text: recipeText(
          'amber',
          [
            ...before,
            brewerStep('stock', 'stocktaker', step),
            ...(before.length > 0 ? [{ action: 'openPullRequest' }] : []),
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

  it('loads with a diff/ lens after a step that commits, the control of the refusals below', () => {
    loads(loadRecipes(files(stocktaking, { lens: 'diff/security' })));
  });

  it('loads with a diff/ lens where no step before it commits, since it reads no plan', () => {
    loads(loadRecipes(files(stocktaking, { lens: 'diff/security' }, [])));
  });

  // The same recipe with a Taster in the step: the exemption is the Stocktaker's alone.
  it("refuses a Taster's diff/ lens where no step before it commits, which the Stocktaker's step is exempt from", () => {
    const taster = { output: { doc: 'taste.md', schema: 'tasting' } };
    const problems = problemsOf(loadRecipes(files(taster, { lens: 'diff/security' }, [])));
    assert.ok(
      problems.includes(
        'recipes/amber.jsonc: step "stock" reviews a plan, since no step before it commits, and names the lens "diff/security", which reviews a diff: name a lens of lenses/plan/ (ADR 0143)',
      ),
      problems.join('\n'),
    );
  });

  it('refuses a step with no lens, naming the step, the Stocktaker and the folder', () => {
    assert.deepEqual(problemsOf(loadRecipes(files(stocktaking, {}))), [
      'recipes/amber.jsonc: step "stock" has the Stocktaker "stocktaker" and no "lens": name the diff/ lens it reads the code through (ADR 0143)',
    ]);
  });

  it('refuses a plan/ lens, though the lens file exists, naming the step, the lens and the folder', () => {
    assert.deepEqual(problemsOf(loadRecipes(files(stocktaking, { lens: 'plan/security' }))), [
      'recipes/amber.jsonc: step "stock" names the lens "plan/security" for the Stocktaker "stocktaker", which reads through a lens of lenses/diff/ (ADR 0143)',
    ]);
  });

  it('refuses a plan/ lens where no step before it commits too', () => {
    assert.deepEqual(problemsOf(loadRecipes(files(stocktaking, { lens: 'plan/security' }, []))), [
      'recipes/amber.jsonc: step "stock" names the lens "plan/security" for the Stocktaker "stocktaker", which reads through a lens of lenses/diff/ (ADR 0143)',
    ]);
  });

  it('refuses several lenses together, which only a Taster reads', () => {
    const several = { lenses: ['diff/security', 'diff/necessity'] };
    assert.deepEqual(problemsOf(loadRecipes(files(stocktaking, several))), [
      'recipes/amber.jsonc: step "stock" has "lenses", but its brewer "stocktaker" is no Taster: a lens step\'s brewer answers with the out doc schema "tasting" (ADR 0161, ADR 0220)',
      'recipes/amber.jsonc: step "stock" has the Stocktaker "stocktaker" and no "lens": name the diff/ lens it reads the code through (ADR 0143)',
    ]);
  });

  it('refuses a code/ lens, since no third lens folder takes one', () => {
    const problems = problemsOf(loadRecipes(files(stocktaking, { lens: 'code/security' })));
    assert.ok(
      problems.some(
        (line) =>
          line.startsWith('recipes/amber.jsonc: ') &&
          line.includes('diff/<name>') &&
          line.includes('plan/<name>') &&
          line.includes('lens'),
      ),
      problems.join('\n'),
    );
  });

  it('refuses a brewer that has the input lens already, which its step would give twice', () => {
    const own = { ...stocktaking, inputs: [{ name: 'lens', from: 'order' }] };
    assert.deepEqual(problemsOf(loadRecipes(files(own, { lens: 'diff/security' }))), [
      'recipes/amber.jsonc: step "stock" gives the Stocktaker "stocktaker" its lens as the input "lens", which the brewer has already (ADR 0161)',
    ]);
  });
});
