import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { loadRecipes } from '../../src/engine/recipe-files.ts';
import { readJsonc } from '../../src/schemas/read.ts';
import { DefaultRecipe } from '../../src/schemas/recipe.ts';
import { testGuidance } from '../helpers/brewery-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const root = join(import.meta.dirname, '..', '..', 'defaults');
// Default brewers and lenses are Markdown, so every JSONC file under defaults/ is a recipe
// wherever it is, except the defaults' models.jsonc.
const recipes = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
  (name) => name.endsWith('.jsonc') && name !== 'models.jsonc',
);

// Default recipes are language-independent: their check steps name one of the five
// checks, never a literal command. That DefaultRecipe rejects a literal command, also inside a
// loop, is tested in recipe.test.ts.
describe('the recipes under defaults/', () => {
  if (recipes.length === 0) {
    it.todo('check the default recipes, once there are any');
  }
  for (const file of recipes) {
    it(`${file} is a default recipe, with named checks only`, () => {
      const result = readJsonc(readFileSync(join(root, file), 'utf8'), DefaultRecipe);
      assert.equal(result.valid, true, result.valid ? '' : result.reason);
    });
  }
});

describe("the sessions a person sits with, outside the mash's", () => {
  for (const [recipe, stepId] of [
    ['pilot-batch', 'panel'],
    ['stocktake', 'walk-through'],
    ['security-stocktake', 'walk-through'],
  ] as const) {
    it(`${recipe}'s ${stepId} has its brewer tell the person to press Ctrl+D twice`, () => {
      const loaded = loadRecipes(readBreweryFiles(join(root, '..', 'no-brewery')));
      assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
      const prompt = loaded.brewers.find(recipe, stepId)?.interactive?.prompt ?? '';
      assert.match(prompt, /\btell the person to press Ctrl\+D twice to end the session\b/);
      assert.doesNotMatch(prompt, /Ctrl\+C/);
    });
  }
});

describe('mash-in and the Innkeeper (ADR 0232)', () => {
  it("asks at its one step, through a read-only Innkeeper on standard, offering Foedrum's other recipes", () => {
    const loaded = loadRecipes(readBreweryFiles(join(root, '..', 'no-brewery')));
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const mashIn = loaded.recipes.find('mash-in');
    assert.equal(mashIn?.firstStep, 'innkeep');
    assert.deepEqual(mashIn?.steps, ['innkeep']);
    assert.equal(mashIn?.choosesRecipe('innkeep'), true);
    const step = loaded.brewers.find('mash-in', 'innkeep');
    const { name, model, access, tools, output } = step?.brewer ?? {};
    assert.deepEqual(
      { name, model, access, allow: tools?.allow, schema: output?.schema },
      {
        name: 'innkeeper',
        model: 'standard',
        access: 'read',
        allow: ['read', 'search', 'find', 'edit(mash-in.md)'],
        schema: 'recipeChoice',
      },
    );
    assert.deepEqual(
      step?.choices?.map(({ name }) => name),
      [
        'deep-brew',
        'deep-mash',
        'dry-hop',
        'infection-check',
        'mash',
        'nip',
        'pilot-batch',
        'pint',
        'split-batch',
      ],
    );
  });

  it('the Innkeeper offers deep-mash as the deep plan', () => {
    const text = readFileSync(join(root, 'brewers', 'innkeeper.md'), 'utf8');
    assert.match(text, /`deep-mash` for a deep one/);
  });

  it("the Innkeeper judges a change that would touch a repository's sensitive paths as one that can reach a lot, naming no recipe for it", () => {
    const text = readFileSync(join(root, 'brewers', 'innkeeper.md'), 'utf8');
    const lines = text.split('\n').filter((line) => /sensitive paths?/i.test(line));
    assert.ok(lines.length > 0, 'the Innkeeper says nothing of sensitive paths');
    assert.ok(
      lines.some((line) => /reach a lot/.test(line)),
      lines.join('\n'),
    );
    // A fact to judge with, not a rule: the recipes' guidance still chooses.
    assert.doesNotMatch(lines.join('\n'), /deep-brew/);
  });

  it("the Innkeeper gets the Brewery's repositories as an input", () => {
    const loaded = loadRecipes(readBreweryFiles(join(root, '..', 'no-brewery')));
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const inputs = loaded.brewers.find('mash-in', 'innkeep')?.brewer.inputs;
    assert.ok(
      inputs?.some(({ name, from }) => name === 'repositories' && from === 'repositories'),
      JSON.stringify(inputs),
    );
  });
});

describe('deep-mash (ADR 0372)', () => {
  const loaded = loadRecipes(readBreweryFiles(join(root, '..', 'no-brewery')));

  it('the default recipes hold deep-mash, of type mash', () => {
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const files = readdirSync(join(root, 'recipes'));
    assert.ok(files.includes('deep-mash.jsonc'), files.join(', '));
    const deepMash = loaded.recipes.find('deep-mash');
    assert.equal(deepMash?.type, 'mash');
    assert.equal(deepMash?.children('taste')?.length, 7);
  });
});

describe("mash's Brewmaster and the Brewery's recipes (ADR 0234, ADR 0232)", () => {
  it('is given the recipes a sub-order may run with, those of type brew (ADR 0365)', () => {
    const loaded = loadRecipes(readBreweryFiles(join(root, '..', 'no-brewery')));
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const step = loaded.brewers.find('mash', 'plan');
    assert.ok(
      step?.brewer.inputs.some(({ from }) => from === 'recipes'),
      'the Brewmaster names the recipes input',
    );
    assert.deepEqual(
      step?.choices?.map(({ name }) => name),
      ['deep-brew', 'dry-hop', 'infection-check', 'nip', 'pint', 'split-batch'],
    );
  });

  it("is given deep-mash's sub-order recipes without a recipe that waits for a scope's approval (regression test)", () => {
    const loaded = loadRecipes(readBreweryFiles(join(root, '..', 'no-brewery')));
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const offered =
      loaded.brewers.find('deep-mash', 'plan')?.choices?.map(({ name }) => name) ?? [];
    assert.ok(offered.includes('pint'), String(offered));
    assert.ok(!offered.includes('pilot-batch'), offered.join(', '));
  });
});

describe('split-batch (#1770)', () => {
  const loaded = loadRecipes(readBreweryFiles(join(root, '..', 'no-brewery')));
  const recipe = () => {
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    return loaded.recipes.find('split-batch') ?? assert.fail('no recipe split-batch');
  };

  it('is a default recipe of type brew', () => {
    assert.ok(readdirSync(join(root, 'recipes')).includes('split-batch.jsonc'));
    assert.equal(recipe().type, 'brew');
  });

  it('writes the change, measures it, audits it, tastes the diff, then opens the pull request', () => {
    const split = recipe();
    assert.deepEqual(split.steps, ['write', 'measure', 'audit', 'taste', 'open-pull-request']);
    assert.equal(split.firstStep, 'write');
    assert.equal(split.action('open-pull-request'), 'openPullRequest');
    assert.ok(loaded.valid && loaded.brewers.find('split-batch', 'write') !== undefined);
  });

  it('measures in a check step, not a brewer step', () => {
    const split = recipe();
    assert.equal(split.check('measure'), true);
    assert.ok(loaded.valid && loaded.brewers.find('split-batch', 'measure') === undefined);
  });

  it('sends the cases the new text still misses back to the brewer once', () => {
    const split = recipe();
    assert.equal(split.routesTo('measure', 'failed'), 'write');
    assert.equal(split.maxRounds('measure', 'failed'), 1);
  });

  it("sends the prompt audit's findings to the brewer", () => {
    const split = recipe();
    assert.ok(loaded.valid && loaded.brewers.find('split-batch', 'audit') !== undefined);
    assert.equal(split.routesTo('audit', 'findings'), 'write');
    assert.equal(split.maxRounds('audit', 'findings'), 1);
  });

  it('tastes the diff with a Taster', () => {
    recipe();
    assert.ok(loaded.valid);
    assert.equal(loaded.brewers.find('split-batch', 'taste')?.brewer.name, 'taster');
  });

  it('is offered with guidance that keeps it to an order of text a model reads, not of code', () => {
    recipe();
    assert.ok(loaded.valid);
    const offered = loaded.brewers.find('mash-in', 'innkeep')?.choices ?? [];
    const guidance = offered.find(({ name }) => name === 'split-batch')?.guidance;
    assert.ok(guidance !== undefined, 'split-batch is not offered with guidance');
    assert.match(guidance.chooseWhen, /text a model reads/);
    assert.match(guidance.chooseWhen, /model level/);
    assert.match(guidance.notWhen, /code/);
  });
});

describe('split-batch in the docs and the decision record (#1770)', () => {
  const docs = join(root, '..', 'docs');
  const read = (...path: string[]) => readFileSync(join(docs, ...path), 'utf8');

  it('is in the default recipes page, with what it measures', () => {
    const text = read('design', 'recipes', 'defaults.md');
    assert.match(text, /split-batch/);
  });

  it('is in the evaluation page, which no longer says no recipe step starts the escaped run', () => {
    const text = read('design', 'evaluation.md');
    assert.match(text, /split-batch/);
    assert.doesNotMatch(text, /no CI job, recipe step or package script starts it/);
  });

  it('has a new ADR 1770 that names the recipe and amends every record whose rule it changes', () => {
    const name = readdirSync(join(docs, 'adr')).find((file) => file.startsWith('1770-'));
    assert.ok(name !== undefined, 'no docs/adr/1770-*.md');
    const text = read('adr', name);
    assert.match(text, /^# 1770\. /m);
    const status = text.split('\n').find((line) => line.startsWith('Date: ')) ?? '';
    // 0057 says no recipe step starts the escaped run, 0672 owns the escaped run and 0167 the layout
    // of the pull request, which gains the Measurement section.
    for (const number of ['0057', '0672', '0167']) {
      assert.match(status, new RegExp(`Amends[^·]*\\[${number}\\]\\(${number}-[^)]+\\.md\\)`));
    }
    const linked = [...status.matchAll(/\]\((\d{4}-[^)]+\.md)\)/g)].map((match) => match[1] ?? '');
    for (const file of linked) assert.ok(readdirSync(join(docs, 'adr')).includes(file), file);
    assert.match(text, /split-batch/);
  });

  it('is named in the pull request page, which says where the Measurement section comes', () => {
    const text = read('design', 'recipes', 'open-pull-request.md');
    const removed = text.indexOf('`## Removed checks`');
    const measurement = text.indexOf('`## Measurement`');
    assert.ok(removed >= 0, 'the page no longer names the Removed checks section');
    assert.ok(measurement > removed, 'the page does not name the Measurement section after it');
  });
});

describe('the default plan lens (ADR 0312)', () => {
  it('a step after plan that names plan/naive-reader loads it from defaults/lenses/plan/', () => {
    const files = readBreweryFiles(join(root, '..', 'no-brewery'));
    const steps = [
      brewerStep('plan', 'brewmaster', { model: 'strong', effort: 'larger' }),
      brewerStep('naive', 'taster', {
        model: 'standard',
        effort: 'moderate',
        lens: 'plan/naive-reader',
        onFindings: { goto: 'plan', maxRounds: 1 },
      }),
    ];
    const kettle = {
      name: 'kettle',
      type: 'mash',
      description: 'Plan, then read it.',
      guidance: testGuidance,
      testFirst: false,
      steps,
    };
    const loaded = loadRecipes({
      ...files,
      recipes: [{ path: 'recipes/kettle.jsonc', text: JSON.stringify(kettle) }],
    });
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const lens = loaded.brewers.find('kettle', 'naive')?.lenses?.get('plan/naive-reader');
    assert.equal(lens?.path, 'defaults/lenses/plan/naive-reader.md');
  });
});

describe("the default recipes' Tasters, every finding routed (ADR 0354)", () => {
  const loaded = loadRecipes(readBreweryFiles(join(root, '..', 'no-brewery')));

  it('every default recipe loads', () => {
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  });

  for (const [name, children] of [
    ['mash', ['coverage', 'sizing', 'naive-reader']],
    [
      'deep-mash',
      [
        'coverage',
        'sizing',
        'naive-reader',
        'order-and-overlap',
        'testability',
        'recipe-fit',
        'security',
      ],
    ],
  ] as const) {
    it(`${name} sends every plan lens's findings back to the plan, twice at most in all`, () => {
      assert.ok(loaded.valid);
      const recipe = loaded.recipes.find(name);
      assert.deepEqual(recipe?.children('taste'), [...children]);
      for (const child of children) {
        assert.equal(recipe.routesTo(child, 'findings'), 'plan', child);
        assert.equal(recipe.maxRounds(child, 'findings'), 2, child);
      }
    });
  }

  it("pint's correctness runs again after every round back, its other Tasters only on findings (ADR 0357)", () => {
    assert.ok(loaded.valid);
    const pint = loaded.recipes.find('pint');
    const children = pint?.children('taste') ?? [];
    assert.deepEqual(
      children.filter((child) => pint?.everyRound(child)),
      ['correctness'],
    );
  });

  for (const name of ['mash', 'deep-mash']) {
    it(`${name}'s plan lenses run again only on findings, none every round (ADR 0357)`, () => {
      assert.ok(loaded.valid);
      const recipe = loaded.recipes.find(name);
      const children = recipe?.children('taste') ?? [];
      assert.ok(children.length > 0);
      assert.deepEqual(
        children.filter((child) => recipe?.everyRound(child)),
        [],
      );
    });
  }
});

describe('rack (ADR 0383)', () => {
  it('loads from the defaults: a human gate, then its three actions, and no model is offered it', () => {
    const loaded = loadRecipes(readBreweryFiles(join(root, '..', 'no-brewery')));
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    const rack = loaded.recipes.find('rack');
    assert.deepEqual(
      rack?.steps.map((id) => [id, rack.action(id), rack.olderThan(id)]),
      [
        ['approval', 'gate', undefined],
        ['archive', 'archive', undefined],
        ['delete-archives', 'deleteArchives', 180 * 86_400_000],
        ['delete-temporary', 'deleteTemporary', 2 * 86_400_000],
      ],
    );
    const offered = loaded.brewers.find('mash-in', 'innkeep')?.choices?.map(({ name }) => name);
    assert.ok(offered !== undefined && !offered.includes('rack'), String(offered));
  });
});
