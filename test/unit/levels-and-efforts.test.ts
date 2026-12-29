// A brewer names a model level and an effort of Foedrum's own, which models.jsonc's `claude` block
// translates into the model and the effort `claude` runs with. Pure: serveSetup over the files'
// text and Foedrum's defaults, no process starts.

import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { effortOf, modelOf } from '../../src/brewers/attempt-session.ts';
import { claudeArgs } from '../../src/brewers/claude/command.ts';
import { type ServeInputs, type ServeSetup, serveSetup } from '../../src/cli/serve-config.ts';
import { FOEDRUM_DEFAULTS, readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { type BreweryFile, loadRecipes } from '../../src/engine/recipe-files.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { ModelsConfig } from '../../src/schemas/models.ts';
import { Recipe } from '../../src/schemas/recipe.ts';
import { brewerText, testGuidance } from '../helpers/brewery-files.ts';
import { agentsFile } from '../helpers/models.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { brewer as cellarman, recipe, serveInputs } from '../helpers/serve-brewery.ts';

/**
 * Every brewer step of the default recipes, its brewer, and the model and effort its `claude` line
 * gets ([defaults](docs/design/recipes/defaults.md)).
 */
const DEFAULT_STEPS: readonly (readonly [string, string, string, string])[] = [
  ['deep-brew/survey', 'maltster-survey', 'sonnet', 'medium'],
  ['deep-brew/map', 'maltster-map', 'haiku', 'medium'],
  ['deep-brew/gauge', 'gauger', 'sonnet', 'medium'],
  ['deep-brew/implement', 'cellarman', 'sonnet', 'high'],
  ['deep-brew/fine', 'finer-fine', 'sonnet', 'medium'],
  ['deep-brew/mutants', 'brett', 'sonnet', 'medium'],
  ['deep-brew/docs', 'scrivener-docs', 'sonnet', 'medium'],
  ['deep-brew/taste', 'taster', 'opus', 'low'],
  ['deep-mash/plan', 'brewmaster', 'opus', 'medium'],
  ['deep-mash/coverage', 'taster', 'opus', 'medium'],
  ['deep-mash/sizing', 'taster', 'sonnet', 'medium'],
  ['deep-mash/order-and-overlap', 'taster', 'sonnet', 'medium'],
  ['deep-mash/testability', 'taster', 'sonnet', 'medium'],
  ['deep-mash/security', 'taster', 'opus', 'medium'],
  ['deep-mash/lauter', 'brewmaster', 'opus', 'medium'],
  ['dry-hop/map', 'maltster-map', 'haiku', 'medium'],
  ['dry-hop/polish', 'finer-polish', 'opus', 'medium'],
  ['dry-hop/blend', 'blender', 'opus', 'medium'],
  ['dry-hop/acceptance', 'taster', 'sonnet', 'low'],
  ['dry-hop/test-design', 'taster', 'sonnet', 'low'],
  ['dry-hop/design-conformance', 'taster', 'sonnet', 'low'],
  ['infection-check/survey', 'maltster-survey', 'sonnet', 'medium'],
  ['infection-check/map', 'maltster-map', 'haiku', 'medium'],
  ['infection-check/validate', 'microbiologist-validate', 'opus', 'medium'],
  ['infection-check/triage', 'microbiologist-reproduce', 'opus', 'medium'],
  ['infection-check/implement', 'cellarman', 'sonnet', 'high'],
  ['infection-check/fine', 'finer-fine', 'sonnet', 'medium'],
  ['infection-check/blend', 'blender', 'opus', 'medium'],
  ['infection-check/docs', 'scrivener-docs', 'sonnet', 'medium'],
  ['infection-check/correctness', 'taster', 'sonnet', 'low'],
  ['infection-check/acceptance', 'taster', 'sonnet', 'low'],
  ['infection-check/security', 'taster', 'sonnet', 'low'],
  ['infection-check/design-conformance', 'taster', 'sonnet', 'low'],
  ['mash-in/innkeep', 'innkeeper', 'sonnet', 'low'],
  ['mash/plan', 'brewmaster', 'opus', 'medium'],
  ['mash/coverage', 'taster', 'opus', 'medium'],
  ['mash/sizing', 'taster', 'sonnet', 'medium'],
  ['mash/lauter', 'brewmaster', 'opus', 'medium'],
  ['nip/map', 'maltster-map', 'haiku', 'medium'],
  ['nip/nip', 'nipper', 'opus', 'medium'],
  ['nip/docs', 'scrivener-docs', 'sonnet', 'medium'],
  ['pint/survey', 'maltster-survey', 'sonnet', 'medium'],
  ['pint/map', 'maltster-map', 'haiku', 'medium'],
  ['pint/gauge', 'gauger', 'sonnet', 'medium'],
  ['pint/implement', 'cellarman', 'sonnet', 'high'],
  ['pint/fine', 'finer-fine', 'sonnet', 'medium'],
  ['pint/docs', 'scrivener-docs', 'sonnet', 'medium'],
  ['pint/correctness', 'taster', 'sonnet', 'low'],
  ['pint/acceptance', 'taster', 'sonnet', 'low'],
  ['pint/security', 'taster', 'sonnet', 'low'],
  ['pint/design-conformance', 'taster', 'sonnet', 'low'],
];

const SESSION = '0f8fad5b-d9cb-469f-a165-70867728950e';

const ready = (given: ServeInputs): ServeSetup => {
  const result = serveSetup(given);
  assert.equal(result.kind, 'ready', result.kind === 'refused' ? result.problems.join('\n') : '');
  return result.kind === 'ready' ? result.setup : assert.fail();
};
const refused = (given: ServeInputs): string[] => {
  const result = serveSetup(given);
  return result.kind === 'refused' ? result.problems : assert.fail('serve was not refused');
};

/** serve's inputs for a Brewery of Foedrum's defaults alone, `own` as its models.jsonc. */
const defaultsBrewery = (own: string | undefined): ServeInputs =>
  serveInputs({
    files: {
      ...serveInputs().files,
      models: own,
      brewery: readBreweryFiles(join(FOEDRUM_DEFAULTS, 'no-such-brewery')),
    },
  });

/** The `--model` and `--effort` of the `claude` line of `step` (`<recipe>/<step id>`). */
const lineOf = (
  setup: ServeSetup,
  step: string,
): { model: string | undefined; effort: string | undefined } => {
  const [name = '', stepId = ''] = step.split('/');
  const found = setup.brewers.find(name, stepId);
  assert.ok(found !== undefined, `no brewer step ${step}`);
  const args = claudeArgs({
    model: modelOf(setup.models, found.brewer),
    effort: effortOf(setup.models, found.brewer),
    settingsFile: 'settings.json',
    tools: ['Read'],
    session: { kind: 'new', id: SESSION },
  });
  const value = (option: string) => args[args.indexOf(option) + 1];
  return { model: value('--model'), effort: value('--effort') };
};

describe('model levels and efforts of Foedrum’s own (#1058, ADR 0397)', () => {
  it('each default brewer step runs on its pinned claude --model and --effort', () => {
    const setup = ready(defaultsBrewery(undefined));
    for (const [step, name, model, effort] of DEFAULT_STEPS) {
      const [recipeName = '', stepId = ''] = step.split('/');
      assert.equal(setup.brewers.find(recipeName, stepId)?.brewer.name, name, step);
      assert.deepEqual(lineOf(setup, step), { model, effort }, step);
    }
  });

  it('runs every strong step of every default recipe at moderate effort, but the Taster of all seven diff lenses at small', () => {
    const setup = ready(defaultsBrewery(undefined));
    const recipes = readdirSync(join(FOEDRUM_DEFAULTS, 'recipes'))
      .filter((file) => file.endsWith('.jsonc'))
      .map((file) => file.slice(0, -'.jsonc'.length));
    const strong = recipes.flatMap((recipe) =>
      (setup.recipes.find(recipe)?.steps ?? []).flatMap((step) => {
        const brewer = setup.brewers.find(recipe, step)?.brewer;
        return brewer?.model === 'strong' ? [[`${recipe}/${step}`, brewer.effort] as const] : [];
      }),
    );
    assert.ok(strong.length > 0, 'no default step is strong');
    const small = ['deep-brew/taste', 'guest-tasting/taste'];
    for (const [step, effort] of strong) {
      assert.equal(effort, small.includes(step) ? 'small' : 'moderate', step);
    }
    for (const step of small) {
      assert.ok(
        strong.some(([name]) => name === step),
        step,
      );
    }
  });

  it('the default claude_sub agent maps extreme to the fable family, and no default brewer or step names extreme', () => {
    const setup = ready(defaultsBrewery(undefined));
    assert.equal(setup.agent, 'claude_sub');
    assert.equal(setup.models.models.extreme, 'fable');
    for (const [step] of DEFAULT_STEPS) {
      const [recipeName = '', stepId = ''] = step.split('/');
      assert.notEqual(setup.brewers.find(recipeName, stepId)?.brewer.model, 'extreme', step);
    }
  });

  it("a Brewery's models.jsonc that maps larger to xhigh passes --effort xhigh to every larger step and changes nothing else", () => {
    const own = agentsFile({ claude_sub: { efforts: { larger: 'xhigh' } } });
    const setup = ready(defaultsBrewery(own));
    for (const [step, , model, effort] of DEFAULT_STEPS) {
      const moved = effort === 'high' ? 'xhigh' : effort;
      assert.deepEqual(lineOf(setup, step), { model, effort: moved }, step);
    }
  });

  it("a step whose effort has no translation refuses the start with a line naming the step's brewer", () => {
    const steps = [
      brewerStep('brew', 'gauger', { model: 'standard', effort: 'full' }),
      { action: 'openPullRequest' },
    ];
    const problems = refused(gaugerBrewery({}, steps));
    assert.deepEqual(problems, [
      'recipes/stout.jsonc: step "brew" of the brewer "gauger" names the effort "full", which the agent "claude_sub" in models.jsonc has no effort for',
    ]);
  });

  it('a step whose level and effort both have no translation refuses the start with a line for each', () => {
    const steps = [
      brewerStep('brew', 'gauger', { model: 'strong', effort: 'full' }),
      { action: 'openPullRequest' },
    ];
    const problems = refused(gaugerBrewery({ models: { standard: 'sonnet' } }, steps));
    assert.deepEqual(problems, [
      'recipes/stout.jsonc: step "brew" of the brewer "gauger" names the level "strong", which the agent "claude_sub" in models.jsonc has no model for',
      'recipes/stout.jsonc: step "brew" of the brewer "gauger" names the effort "full", which the agent "claude_sub" in models.jsonc has no effort for',
    ]);
  });

  it("a step's level with no model refuses the start, as an alias with no model did", () => {
    const steps = [
      brewerStep('brew', 'gauger', { model: 'strong', effort: 'moderate' }),
      { action: 'openPullRequest' },
    ];
    const problems = refused(gaugerBrewery({ models: { light: 'haiku' } }, steps));
    assert.deepEqual(problems, [
      'recipes/stout.jsonc: step "brew" of the brewer "gauger" names the level "strong", which the agent "claude_sub" in models.jsonc has no model for',
    ]);
  });

  it("a step's effort override takes Foedrum's level and refuses a Claude Code word", () => {
    const stout = (effort: string) => ({
      name: 'stout',
      type: 'brew',
      description: 'Brews an order in one step.',
      guidance: testGuidance,
      testFirst: false,
      steps: [
        // The effort is any string, so it goes on top of the step the helper builds.
        { ...brewerStep('brew', 'cellarman', { model: 'standard' }), effort },
        { action: 'openPullRequest' },
      ],
    });
    for (const level of ['small', 'moderate', 'larger', 'full']) {
      assert.equal(Recipe.safeParse(stout(level)).success, true, level);
    }
    for (const word of ['low', 'medium', 'high', 'xhigh', 'max']) {
      assert.equal(Recipe.safeParse(stout(word)).success, false, word);
    }
  });

  it('a brewer file that names a model or an effort is refused: its steps name them (ADR 0397)', () => {
    const fields = JSON.parse(cellarman.split('---')[1] ?? '');
    assert.equal(BrewerFrontmatter.safeParse(fields).success, true, 'neither');
    assert.equal(
      BrewerFrontmatter.safeParse({ ...fields, model: 'standard' }).success,
      false,
      'a model',
    );
    assert.equal(
      BrewerFrontmatter.safeParse({ ...fields, effort: 'moderate' }).success,
      false,
      'an effort',
    );
  });

  it('a brewer step without a model or an effort is refused, naming the recipe file, the step and the field, alone, in a parallel group and interactive (ADR 0397)', () => {
    const recipeOf = (name: string, steps: readonly unknown[]) => ({
      path: `recipes/${name}.jsonc`,
      text: JSON.stringify({
        name,
        type: 'brew',
        description: 'Brews an order.',
        guidance: testGuidance,
        testFirst: false,
        steps,
      }),
    });
    const loaded = loadRecipes({
      recipes: [
        recipeOf('stout', [
          brewerStep('brew', 'cellarman', { effort: 'moderate' }),
          { action: 'openPullRequest' },
        ]),
        recipeOf('porter', [
          brewerStep('brew', 'cellarman', { model: 'standard', effort: 'moderate' }),
          {
            id: 'taste',
            parallel: [
              brewerStep('one', 'taster', { lens: 'diff/correctness', model: 'standard' }),
              brewerStep('two', 'taster', {
                lens: 'diff/security',
                model: 'standard',
                effort: 'moderate',
              }),
            ],
            onFindings: { goto: 'brew', maxRounds: 1 },
          },
          { action: 'openPullRequest' },
        ]),
        recipeOf('ale', [
          brewerStep('talk', 'cellarman', { interactive: true, prompt: 'Talk it over.' }),
          { action: 'openPullRequest' },
        ]),
      ],
      brewers: [
        { path: 'brewers/cellarman.md', text: cellarman },
        {
          path: 'brewers/taster.md',
          text: brewerText('taster', { output: { doc: 'taste.md', schema: 'tasting' } }),
        },
      ],
      lenses: [
        { path: 'lenses/diff/correctness.md', text: 'Correctness.' },
        { path: 'lenses/diff/security.md', text: 'Security.' },
      ],
    });
    assert.equal(loaded.valid, false);
    const problems = loaded.valid ? [] : loaded.problems;
    const line = (path: string, step: string, brewer: string, field: string) =>
      `${path}: step "${step}" of the brewer "${brewer}" names no "${field}": every brewer step names its model level and its effort`;
    for (const expected of [
      line('recipes/stout.jsonc', 'brew', 'cellarman', 'model'),
      line('recipes/porter.jsonc', 'one', 'taster', 'effort'),
      line('recipes/ale.jsonc', 'talk', 'cellarman', 'model'),
      line('recipes/ale.jsonc', 'talk', 'cellarman', 'effort'),
    ]) {
      assert.ok(problems.includes(expected), `${expected}\nnot in:\n${problems.join('\n')}`);
    }
  });

  it("models.jsonc holds an agent of models by level and efforts by Foedrum's effort, each a Claude Code word, and no brewers swap (ADR 0397, ADR 1597)", () => {
    const accepted = (value: unknown) => ModelsConfig.safeParse(value).success;
    const kind = 'claude';
    assert.equal(
      accepted({
        claude_sub: {
          kind,
          models: { light: 'haiku', standard: 'claude-sonnet-5-5', strong: 'opus' },
          efforts: { small: 'low', moderate: 'medium', larger: 'high', full: 'max' },
        },
      }),
      true,
    );
    assert.equal(accepted({ claude_sub: { kind, efforts: { larger: 'xhigh' } } }), true);
    assert.equal(accepted({ models: { builder: 'sonnet' } }), false, 'an alias outside an agent');
    assert.equal(
      accepted({ claude_sub: { kind, models: { builder: 'sonnet' } } }),
      false,
      'an alias',
    );
    assert.equal(
      accepted({ claude_sub: { kind, efforts: { high: 'high' } } }),
      false,
      'a Claude word as key',
    );
    assert.equal(
      accepted({ claude_sub: { kind, efforts: { larger: 'hard' } } }),
      false,
      'an unknown word',
    );
    assert.equal(
      accepted({ claude_sub: { kind, models: { strong: 'opus' } }, brewers: { taster: 'strong' } }),
      false,
      'a brewers swap',
    );
  });
});

/** Recipe stout's steps, `steps`, brewed by the default Gauger, over defaults with `agent` on top. */
function gaugerBrewery(agent: Record<string, unknown>, steps: readonly unknown[]): ServeInputs {
  const text = cellarman.replace('"name": "cellarman"', '"name": "gauger"');
  const stout = JSON.stringify({ ...JSON.parse(recipe), steps });
  const defaults: BreweryFile = {
    path: 'defaults/models.jsonc',
    text: agentsFile({
      claude_sub: {
        models: { light: 'haiku', standard: 'sonnet', strong: 'opus' },
        efforts: { small: 'low', moderate: 'medium' },
        ...agent,
      },
    }),
  };
  return serveInputs({
    files: {
      ...serveInputs().files,
      models: undefined,
      brewery: {
        recipes: [{ path: 'recipes/stout.jsonc', text: stout }],
        brewers: [],
        defaults: { brewers: [{ path: 'defaults/brewers/gauger.md', text }], models: defaults },
      },
    },
  });
}
