// The edges of what a security stocktake's recipe and brewer files may say (#1987): which lines of a
// lens are its attack classes, a `classes` list and a `when` field the recipe schema takes, and the
// `group:` input's source and refusals. Pure: no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inputsOf } from '../../src/brewers/attempt-inputs.ts';
import { fold } from '../../src/engine/fold.ts';
import { earlierFindingsText } from '../../src/engine/recheck-input.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { Recipe } from '../../src/schemas/recipe.ts';
import { brewerText, testGuidance, withStepLevels } from '../helpers/brewery-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { filesWith, group, report, sceptic } from '../helpers/security-stocktake.ts';
import { WALK_BATCH, walkEvents } from '../helpers/stocktake-walk.ts';

const AT_STEP = { model: 'standard', effort: 'larger' } as const;

describe('which lines of a lens are its attack classes (#1987)', () => {
  /** The problems of a recipe whose one hunter names `classes`, read against the lens `lines`. */
  const problemsOf = (
    name: string,
    lines: readonly string[],
    ...more: string[]
  ): readonly string[] => {
    const step = brewerStep('security', 'stocktaker', {
      ...AT_STEP,
      lens: 'diff/security',
      classes: [name, ...more],
    });
    const files = filesWith([group(step), sceptic, report]);
    const lens = { path: 'lenses/diff/security.md', text: `${lines.join('\n')}\n` };
    const loaded = loadRecipes({ ...files, lenses: [...(files.lenses ?? []), lens] });
    return loaded.valid ? [] : loaded.problems;
  };

  it('takes a bold heading with no full stop, and one under a third-level heading of the section', () => {
    assert.deepEqual(problemsOf('Tokens', ['## Look for', '**Tokens** in a log.']), []);
    assert.deepEqual(problemsOf('Tokens', ['## Look for', '### Keys', '**Tokens.**']), []);
  });

  it('takes a bold heading with emphasis inside it whole, up to its closing bold', () => {
    const lines = ['## Look for', '**Tokens *in transit* and at rest.**'];
    assert.deepEqual(problemsOf('Tokens *in transit* and at rest', lines), []);
  });

  for (const [what, lines] of [
    ['a bold phrase inside a line', ['## Look for', 'Flag the **Tokens.** it logs.']],
    ['a bold paragraph above the first heading', ['**Tokens.**', '## Look for', '**Paths.**']],
    ['a heading of a section whose title only starts alike', ['## Look formerly', '**Tokens.**']],
    ['a heading under a section after Look for', ['## Look for', '## Reporting', '**Tokens.**']],
  ] as const) {
    it(`takes ${what} for no class`, () => {
      assert.equal(problemsOf('Tokens', lines).length, 1);
    });
  }

  it('names every class its lens lacks on the one line of the step', () => {
    const problems = problemsOf('Tele\npathy', ['## Look for', '**Tokens.**'], 'Clairvoyance');
    assert.deepEqual(problems, [
      'recipes/security-stocktake.jsonc: step "security" names in "classes" "Tele\\npathy", "Clairvoyance": a class is a bold heading under "## Look for" of the lens "diff/security", which has no such one',
    ]);
  });

  it('refuses a class named twice and a brewer with the input already, each on its own line', () => {
    const own = brewerText('classing', {
      output: { doc: 'stock.md', schema: 'stocktaking' },
      inputs: [{ name: 'classes', from: 'order' }],
    });
    const step = brewerStep('security', 'classing', {
      ...AT_STEP,
      lens: 'diff/security',
      classes: ['Paths', 'Paths'],
    });
    const files = filesWith(
      [group(step), sceptic, report],
      [{ path: 'brewers/classing.md', text: own }],
    );
    const loaded = loadRecipes(files);
    const problems = loaded.valid ? [] : loaded.problems;
    assert.equal(problems.length, 2, problems.join('\n'));
    assert.match(problems[0] ?? '', /twice/);
    assert.match(problems[1] ?? '', /which the brewer has already/);
  });
});

describe('the recipe schema: classes and a hyphenated field (#1987)', () => {
  /** Where a Watchman's step and then one with `more` are refused. */
  const issuesOf = (more: Record<string, unknown>) => {
    const watch = { id: 'threat-model', brewer: 'watchman' };
    const recipe = {
      name: 'r',
      type: 'brew',
      description: 'R.',
      guidance: testGuidance,
      steps: withStepLevels([watch, { id: 'hunt', brewer: 'stocktaker', ...more }]),
    };
    const read = Recipe.safeParse(recipe);
    return read.success ? [] : read.error.issues.map(({ path }) => path.join('.'));
  };

  it('refuses an empty classes list, at its step', () => {
    assert.deepEqual(issuesOf({ classes: ['Paths'] }), []);
    assert.deepEqual(issuesOf({ classes: [] }), ['steps.1']);
  });

  it('takes a when whose field holds a hyphen, but none that starts with one', () => {
    assert.deepEqual(issuesOf({ when: 'threat-model.supply-chain' }), []);
    assert.deepEqual(issuesOf({ when: 'threat-model.-chain' }), ['steps.1']);
  });

  it('takes a when whose field is a single letter', () => {
    assert.deepEqual(issuesOf({ when: 'threat-model.x' }), []);
  });
});

describe('a step with no open finding of its own (#1987)', () => {
  it('is told that none is open for it, not that the stocktake has none', () => {
    assert.equal(
      earlierFindingsText([], 'paths'),
      'No finding of the last stocktake is open for this step.',
    );
  });
});

describe('the input source group:<step id> (#1987)', () => {
  const issuesOf = (from: string) => {
    const [, frontmatter = ''] = brewerText('reader', { inputs: [{ name: 'docs', from }] }).split(
      '---\n',
    );
    const read = BrewerFrontmatter.safeParse(JSON.parse(frontmatter));
    return read.success ? [] : read.error.issues.map(({ path }) => path.join('.'));
  };

  it('takes a path-safe step id and refuses any other, at its path', () => {
    assert.deepEqual(issuesOf('group:stocktaking'), []);
    assert.deepEqual(issuesOf('group:../stocktaking'), ['inputs.0.from']);
  });

  const batch = () => {
    const found = fold(walkEvents([])).batches.get(WALK_BATCH);
    assert.ok(found !== undefined);
    return found;
  };
  const inputs = [{ name: 'docs', from: 'group:stocktaking', trusted: false as const }];
  const planned = (recipeHas: () => boolean) =>
    inputsOf(
      inputs,
      batch(),
      () => undefined,
      '/work',
      new Map(),
      undefined,
      [],
      false,
      undefined,
      undefined,
      recipeHas,
    );

  it('is left out where the recipe has no step of that id', () => {
    assert.deepEqual(
      planned(() => false),
      [],
    );
  });

  it('stops the plan where the step of that id is no parallel group', () => {
    assert.throws(() => planned(() => true), /names step stocktaking, which is no parallel group/);
  });

  it('leaves out a child that has not run yet and reads the one that has', () => {
    const [, frontmatter = ''] = brewerText('stocktaker').split('---\n');
    const hunter = {
      brewer: { ...BrewerFrontmatter.parse(JSON.parse(frontmatter)), ...AT_STEP },
      instructions: 'Take stock.',
    };
    // The batch ran `security` alone: it holds no attempt of `necessity`.
    const read = inputsOf(
      inputs,
      batch(),
      () => hunter,
      '/work',
      new Map(),
      undefined,
      [],
      false,
      undefined,
      undefined,
      () => true,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => ['security', 'necessity'],
    );
    // The entry carries the input's name, not the child's.
    assert.deepEqual(
      read.map(({ name, source }) => ({ name, source })),
      [{ name: 'docs', source: { kind: 'out-doc', step: 'security' } }],
    );
  });
});
