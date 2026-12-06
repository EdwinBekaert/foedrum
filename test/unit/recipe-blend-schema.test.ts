// The keys a recipe names its Blender with (#1402): a step that runs only when a route sends the
// batch to it (`onlyWhenSent`), and a conflict route apart from `onFail` and `onPullRequestFail`
// (`onConflict`).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Recipe, Step } from '../../src/schemas/recipe.ts';

const recipe = (steps: unknown[]) => ({
  name: 'test-recipe',
  type: 'brew',
  description: 'A recipe for tests',
  steps,
});

const implement = { id: 'implement', brewer: 'cellarman', model: 'standard', effort: 'larger' };
const blend = {
  id: 'blend',
  brewer: 'blender',
  model: 'strong',
  effort: 'moderate',
  onlyWhenSent: true,
};
const green = {
  id: 'green',
  check: 'test',
  onFail: { goto: 'implement', maxRounds: 2 },
  onConflict: { goto: 'blend', maxRounds: 3 },
};

describe('a recipe that names a Blender (#1402)', () => {
  it('accepts a brewer step that runs only when a route sends the batch to it', () => {
    const result = Step.safeParse(blend);
    assert.equal(result.success, true, result.error?.message);
  });

  it('accepts a check step with a conflict route beside its onFail route', () => {
    const result = Step.safeParse(green);
    assert.equal(result.success, true, result.error?.message);
  });

  it('accepts the openPullRequest action with a conflict route beside its onPullRequestFail route', () => {
    const result = Step.safeParse({
      action: 'openPullRequest',
      onPullRequestFail: { goto: 'implement', maxRounds: 2 },
      onConflict: { goto: 'blend', maxRounds: 3 },
    });
    assert.equal(result.success, true, result.error?.message);
  });

  it('accepts a recipe whose conflict routes go back to the step before the check', () => {
    const result = Recipe.safeParse(
      recipe([
        implement,
        blend,
        green,
        {
          action: 'openPullRequest',
          onConflict: { goto: 'blend', maxRounds: 3 },
        },
      ]),
    );
    assert.equal(result.success, true, result.error?.message);
  });

  it('rejects a conflict route to an unknown step, pointing at the reference', () => {
    const result = Recipe.safeParse(
      recipe([implement, { ...green, onConflict: { goto: 'ghost', maxRounds: 3 } }]),
    );
    assert.equal(result.success, false);
    assert.deepEqual(
      result.error?.issues.map((issue) => issue.path),
      [['steps', 1, 'onConflict', 'goto']],
    );
  });

  it("rejects an open pull request's conflict route to an unknown step, pointing at the reference", () => {
    const result = Recipe.safeParse(
      recipe([
        implement,
        { action: 'openPullRequest', onConflict: { goto: 'ghost', maxRounds: 3 } },
      ]),
    );
    assert.equal(result.success, false);
    assert.deepEqual(
      result.error?.issues.map((issue) => issue.path),
      [['steps', 1, 'onConflict', 'goto']],
    );
  });

  it('rejects a conflict route to a later step: a route goes back', () => {
    const result = Recipe.safeParse(
      recipe([
        implement,
        { ...green, onConflict: { goto: 'late', maxRounds: 3 } },
        blend,
        { ...implement, id: 'late' },
      ]),
    );
    assert.equal(result.success, false);
    assert.deepEqual(
      result.error?.issues.map((issue) => issue.path),
      [['steps', 1, 'onConflict', 'goto']],
    );
  });

  it('rejects a conflict route of no rounds', () => {
    const result = Step.safeParse({ ...green, onConflict: { goto: 'blend', maxRounds: 0 } });
    assert.equal(result.success, false);
    // A step is a union of its kinds: the check step's branch is the one that names the rounds.
    const [issue] = result.error?.issues ?? [];
    assert.ok(issue?.code === 'invalid_union', JSON.stringify(issue));
    assert.ok(
      issue.errors.some(
        (branch) =>
          JSON.stringify(branch.map(({ path }) => path)) === '[["onConflict","maxRounds"]]',
      ),
      JSON.stringify(issue.errors),
    );
    assert.equal(Step.safeParse(green).success, true);
  });
});
