// What a recipe may not say about its Blender step and its conflict routes, and the pull request's
// route of a recipe with only a conflict route (ADR 1402).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pullRequestRoute, pullRequestWhy } from '../../src/engine/pull-request-fix.ts';
import { type BreweryFiles, loadRecipes } from '../../src/engine/recipe-files.ts';
import { Recipe } from '../../src/schemas/recipe.ts';
import { brewerText, recipeText, writerFile } from '../helpers/brewery-files.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';

const OPEN = 'open-pull-request';

const taster = {
  path: 'brewers/taster.md',
  text: brewerText('taster', { output: { doc: 'taste.md', schema: 'tasting' } }),
};
const lenses = [{ path: 'defaults/lenses/diff/security.md', text: 'Look at security.' }];

const implement = brewerStep('implement', 'cellarman');
const blend = brewerStep('blend', 'blender', { model: 'strong', onlyWhenSent: true });
const security = brewerStep('security', 'taster', { lens: 'diff/security' });
const tasting = {
  id: 'tasting',
  parallel: [security],
  onFindings: { goto: 'implement', maxRounds: 1 },
};
const toBlend = { goto: 'blend', maxRounds: 3 };
const opens = { action: 'openPullRequest' };

const filesOf = (steps: readonly unknown[]): BreweryFiles => ({
  recipes: [{ path: 'recipes/pint.jsonc', text: recipeText('pint', steps, { testFirst: false }) }],
  brewers: [writerFile('cellarman'), writerFile('blender'), taster],
  defaults: { lenses },
});

const problemsOf = (steps: readonly unknown[]): readonly string[] => {
  const result = loadRecipes(filesOf(steps));
  assert.ok(!result.valid, 'the recipe loads');
  return result.problems;
};

const recipeOf = (steps: readonly unknown[]) => {
  const result = loadRecipes(filesOf(steps));
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  const found = result.recipes.find('pint');
  assert.ok(found !== undefined);
  return found;
};

describe('a conflict route is a check step or the openPullRequest action (#1402, ADR 1402)', () => {
  const recipe = (action: string) => ({
    name: 'pint',
    type: 'brew',
    description: 'A pint',
    steps: [implement, blend, { action, onConflict: toBlend }],
  });

  it('refuses an action other than openPullRequest with a conflict route, at the route', () => {
    const result = Recipe.safeParse(recipe('comment'));
    assert.equal(result.success, false);
    assert.deepEqual(
      result.error?.issues.map((issue) => issue.path),
      [['steps', 2, 'onConflict']],
    );
  });

  it('accepts the same route on the openPullRequest action', () => {
    const result = Recipe.safeParse(recipe('openPullRequest'));
    assert.equal(result.success, true, result.error?.message);
  });
});

describe('loadRecipes: a step that runs only when sent, in a parallel group (#1402, ADR 1402)', () => {
  it('refuses a child of a group that runs only when sent: the group schedules every child', () => {
    const sent = { ...tasting, parallel: [{ ...security, onlyWhenSent: true }] };
    assert.deepEqual(problemsOf([implement, sent, opens]), [
      'recipes/pint.jsonc: step "security" in the parallel group "tasting" has "onlyWhenSent", which the engine does not follow in a parallel group (ADR 1402)',
    ]);
  });

  it('loads the same child without it', () => {
    assert.ok(recipeOf([implement, tasting, opens]).has('security'));
  });
});

describe('loadRecipes: a conflict route on a check that merges no base (#1402, ADR 1402)', () => {
  const unmerged = (name: string) =>
    `recipes/pint.jsonc: step "${name}" has "onConflict", which only the last passing check before the openPullRequest action follows, since the base merges there (ADR 1402)`;

  it('refuses it on a passing check that is not the last before the pull request', () => {
    const lint = checkStep('lint', 'lint', { onConflict: toBlend });
    const green = checkStep('green', 'test', { onConflict: toBlend });
    assert.deepEqual(problemsOf([implement, blend, lint, green, opens]), [unmerged('lint')]);
  });

  it('refuses it on the last passing check of a recipe that opens no pull request', () => {
    const green = checkStep('green', 'test', { onConflict: toBlend });
    // Its writers' commits are refused too, as no step opens a pull request with them.
    assert.deepEqual(
      problemsOf([implement, blend, green]).filter((line) => line.includes('"onConflict"')),
      [unmerged('green')],
    );
  });

  it('loads it on the last passing check before the pull request', () => {
    const lint = checkStep('lint', 'lint');
    const green = checkStep('green', 'test', { onConflict: toBlend });
    assert.equal(
      recipeOf([implement, blend, lint, green, opens]).routesTo('green', 'conflict'),
      'blend',
    );
  });

  it("loads it on the check that merges the base when a later passing check's when is false", () => {
    const green = checkStep('green', 'test', { onConflict: toBlend });
    const late = checkStep('late', 'lint', { when: 'recipe.testFirst' });
    const pint = recipeOf([implement, blend, green, late, opens]);
    assert.equal(pint.mergesBase('green'), true);
    assert.equal(pint.routesTo('green', 'conflict'), 'blend');
  });

  it('refuses it on a later passing check whose when is false, which merges no base', () => {
    const green = checkStep('green', 'test');
    const late = checkStep('late', 'lint', { when: 'recipe.testFirst', onConflict: toBlend });
    assert.deepEqual(problemsOf([implement, blend, green, late, opens]), [unmerged('late')]);
  });
});

describe('loadRecipes: a conflict route back to a parallel group (#1402, ADR 1402)', () => {
  const steps = (...after: unknown[]) => [implement, blend, tasting, ...after];
  const route = (name: string) =>
    `recipes/pint.jsonc: step "${name}" routes back to the parallel group "tasting": route to one of the steps before it (ADR 0168)`;

  it("refuses a check's conflict route back to a group", () => {
    const recheck = checkStep('recheck', 'test', {
      onFail: { goto: 'implement', maxRounds: 1 },
      onConflict: { goto: 'tasting', maxRounds: 1 },
    });
    assert.deepEqual(problemsOf(steps(recheck, opens)), [route('recheck')]);
  });

  it("refuses the pull request's conflict route back to a group", () => {
    const open = { action: 'openPullRequest', onConflict: { goto: 'tasting', maxRounds: 1 } };
    assert.deepEqual(problemsOf(steps(open)), [route(OPEN)]);
  });

  it('names a step that routes back to a group by both of its routes once for each', () => {
    const open = {
      action: 'openPullRequest',
      onPullRequestFail: { goto: 'tasting', maxRounds: 1 },
      onConflict: { goto: 'tasting', maxRounds: 1 },
    };
    assert.deepEqual(problemsOf(steps(open)), [route(OPEN), route(OPEN)]);
  });

  it('loads the same conflict route to a step', () => {
    const open = { action: 'openPullRequest', onConflict: toBlend };
    assert.equal(recipeOf(steps(open)).routesTo(OPEN, 'conflict'), 'blend');
  });
});

describe("the pull request's route of a recipe with a conflict route only (#1402, ADR 1402)", () => {
  const onConflictOnly = () =>
    recipeOf([implement, blend, { action: 'openPullRequest', onConflict: toBlend }]);
  const onPullRequestFailOnly = () =>
    recipeOf([
      implement,
      { action: 'openPullRequest', onPullRequestFail: { goto: 'implement', maxRounds: 2 } },
    ]);
  const neither = () => recipeOf([implement, { action: 'openPullRequest' }]);

  it('is the openPullRequest step with either route, and none with neither', () => {
    assert.equal(pullRequestRoute(onConflictOnly()), OPEN);
    assert.equal(pullRequestRoute(onPullRequestFailOnly()), OPEN);
    assert.equal(pullRequestRoute(neither()), undefined);
  });

  it('sends a conflict along its conflict route, and a failing check along onPullRequestFail', () => {
    const both = recipeOf([
      implement,
      blend,
      {
        action: 'openPullRequest',
        onPullRequestFail: { goto: 'implement', maxRounds: 2 },
        onConflict: toBlend,
      },
    ]);
    assert.equal(pullRequestWhy(both, OPEN, true), 'conflict');
    assert.equal(pullRequestWhy(both, OPEN, false), 'pull_request');
  });

  it('sends a conflict along onPullRequestFail when the recipe has no conflict route', () => {
    assert.equal(pullRequestWhy(onPullRequestFailOnly(), OPEN, true), 'pull_request');
  });
});
