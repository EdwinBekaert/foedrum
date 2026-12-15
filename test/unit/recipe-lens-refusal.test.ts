// What a recipe step's lens in no folder of lenses/ says (ADR 0143): it names the two folders a
// lens may be in, whether the step names one lens or several.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

describe('loadRecipes: a lens of a step in no folder of lenses/', () => {
  const taster = { output: { doc: 'taste.md', schema: 'tasting' } };
  const lenses = ['diff/security', 'diff/necessity'].map((name) => ({
    path: `defaults/lenses/${name}.md`,
    text: `Look for ${name}.`,
  }));
  const loadWith = (step: Record<string, unknown>) =>
    loadRecipes({
      recipes: [
        {
          path: 'recipes/amber.jsonc',
          text: recipeText('amber', [brewerStep('taste', 'taster', step)], { testFirst: false }),
        },
      ],
      brewers: [{ path: 'brewers/taster.md', text: brewerText('taster', taster) }],
      defaults: { lenses },
    });

  it('loads a step whose lenses are all in diff/, the control of the refusal below', () => {
    const found = loadWith({
      lenses: ['diff/security', 'diff/necessity'],
      onFindings: { goto: 'taste', maxRounds: 2 },
    });
    const problems = found.valid ? [] : found.problems;
    assert.deepEqual(
      problems.filter((line) => line.includes('diff/<name>')),
      [],
    );
  });

  it('names diff/ and plan/ when one of the lenses together is in a folder of no lens', () => {
    const found = loadWith({ lenses: ['diff/security', 'code/security'] });
    assert.equal(found.valid, false);
    const problems = found.valid ? [] : found.problems;
    assert.ok(
      problems.some(
        (line) =>
          line.startsWith('recipes/amber.jsonc: ') &&
          line.includes('diff/<name>') &&
          line.includes('plan/<name>') &&
          line.includes('lenses'),
      ),
      problems.join('\n'),
    );
  });
});
