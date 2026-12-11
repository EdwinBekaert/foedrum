// A prove step in a loaded recipe (ADR 1192e): the batch never goes on into it as a normal next
// step, and it comes right after the step whose list it proves. Recipe files only; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Batch } from '../../src/engine/fold.ts';
import {
  type BreweryFile,
  type BreweryFiles,
  type LoadedRecipes,
  loadRecipes,
} from '../../src/engine/recipe-files.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const file = (name: string, steps: readonly unknown[]): BreweryFile => ({
  path: `recipes/${name}.jsonc`,
  text: recipeText(name, steps),
});
const brewer = (name: string, fields = {}): BreweryFile => ({
  path: `brewers/${name}.md`,
  text: brewerText(name, fields),
});

const crop = { id: 'crop', brewer: 'cropper', chooses: 'proposals' };
const prove = { id: 'prove', prove: 'crop' };
const brewery = (steps: readonly unknown[]): BreweryFiles => ({
  recipes: [file('learn', steps)],
  brewers: [
    brewer('maltster'),
    brewer('cropper', { output: { doc: 'crop.md', schema: 'learningList' } }),
  ],
});

const batch: Batch = {
  id: '12-1',
  issue: 12,
  lane: { kind: 'brewing' },
  rewinds: [],
  steps: new Map(),
};

const load = (files: BreweryFiles) => loadRecipes(files);
const loaded = (result: LoadedRecipes) => {
  assert.equal(result.valid, true, result.valid ? '' : result.problems.join('\n'));
  return (result as Extract<LoadedRecipes, { valid: true }>).recipes.find('learn');
};

describe('loadRecipes: the step after the step that asks a list skips its prove step (ADR 1192e)', () => {
  const act = brewerStep('act', 'maltster');

  it('goes from the list step to the step after the prove step, and from the prove step too', () => {
    const found = loaded(load(brewery([crop, prove, act])));
    assert.ok(found !== undefined);
    assert.deepEqual(found.after(batch, 'crop'), { kind: 'step', stepId: 'act' });
    assert.deepEqual(found.after(batch, 'prove'), { kind: 'step', stepId: 'act' });
  });

  it('is done after the list step when the prove step is the last', () => {
    const found = loaded(load(brewery([crop, prove])));
    assert.ok(found !== undefined);
    assert.deepEqual(found.after(batch, 'crop'), { kind: 'done', pullRequests: [] });
  });
});

describe('loadRecipes: no route goes to a prove step (ADR 1192e)', () => {
  const routed = (goto: string) =>
    brewery([
      crop,
      prove,
      brewerStep('act', 'maltster', { onBlocked: { findings: { goto, maxRounds: 2 } } }),
    ]);

  it('refuses a route to it, at the route, and loads the same route to the step it proves', () => {
    const refused = loadRecipes(routed('prove'));
    assert.equal(refused.valid, false);
    assert.match(
      refused.valid ? '' : refused.problems.join('\n'),
      /recipes\/learn\.jsonc: .*A route never goes to a prove step: only the end of the list it proves schedules it → at steps\[2\]\.onBlocked\.findings\.goto/,
    );
    assert.ok(loaded(load(routed('crop'))) !== undefined);
  });
});

describe('loadRecipes: a prove step comes right after the step whose list it proves (ADR 1192e)', () => {
  it('refuses a step between the two, naming both, and loads the recipe without it', () => {
    const between = loadRecipes(brewery([crop, brewerStep('review', 'maltster'), prove]));
    assert.equal(between.valid, false);
    assert.match(
      between.valid ? '' : between.problems.join('\n'),
      /recipes\/learn\.jsonc: step "prove" proves the list of step "crop", so it comes right after it/,
    );
    assert.ok(loaded(load(brewery([crop, prove, brewerStep('review', 'maltster')]))) !== undefined);
  });
});
