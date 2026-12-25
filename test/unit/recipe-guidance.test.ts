// A recipe's guidance: what it does is its description; when to choose it, when not,
// and how it is best used are its guidance, which every recipe offered as a choice carries and
// the models that choose a recipe read in their recipes input. Pure: no process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { inputsOf } from '../../src/brewers/attempt-inputs.ts';
import { readBreweryFiles } from '../../src/engine/brewery-files.ts';
import { fold } from '../../src/engine/fold.ts';
import {
  type BreweryFile,
  type BreweryFiles,
  type LoadedRecipes,
  loadRecipes,
} from '../../src/engine/recipe-files.ts';
import { eventBuilders } from '../helpers/events.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';

// The defaults under a Brewery with no files of its own.
const defaults = (): BreweryFiles =>
  readBreweryFiles(join(import.meta.dirname, '..', '..', 'no-brewery'));

const valid = (result: LoadedRecipes): Extract<LoadedRecipes, { valid: true }> => {
  assert.ok(result.valid, result.valid ? '' : result.problems.join('\n'));
  return result;
};

const problemsOf = (files: BreweryFiles): readonly string[] => {
  const result = loadRecipes(files);
  assert.ok(!result.valid, 'the files should not load');
  return result.problems;
};

const stoutGuidance = {
  chooseWhen: 'An order for a stout, poured in one repository',
  notWhen: 'An order for a lager',
  bestUsed: 'With the stout named in the order',
};

/** A Brewery recipe that builds, written out in full; `fields` change it. */
const stout = (fields: Record<string, unknown> = {}): BreweryFile => ({
  path: 'recipes/stout.jsonc',
  text: JSON.stringify({
    name: 'stout',
    type: 'brew',
    description: 'Brews a stout in one step and opens its pull request.',
    guidance: stoutGuidance,
    steps: [
      brewerStep('brew', 'cellarman', { model: 'standard', effort: 'larger' }),
      { action: 'openPullRequest' },
    ],
    testFirst: false,
    ...fields,
  }),
});

/** The recipes input the Innkeeper's step gets, from the loaded recipes. */
const innkeeperRecipes = (loaded: Extract<LoadedRecipes, { valid: true }>): string => {
  const step = loaded.brewers.find('mash-in', 'innkeep') ?? assert.fail('mash-in has no innkeep');
  const batch = fold([
    eventBuilders['batch.ordered']({
      batchId: '12-1',
      order: { issue: 12 },
      routeBy: '2026-11-11T12:00:00.000Z',
    }),
  ]).batches.get('12-1');
  assert.ok(batch !== undefined);
  const inputs = inputsOf({
    inputs: step.brewer.inputs,
    batch,
    stepBrewer: () => undefined,
    worktree: 'worktree',
    brewery: { repositories: [{ repo: 'acme/web', base: 'main' }], own: 'acme/web' },
    choices: step.choices,
  });
  const recipes = inputs.find(({ name }) => name === 'recipes');
  assert.ok(recipes?.read.kind === 'text', JSON.stringify(recipes));
  return recipes.read.text;
};

describe("a default recipe's guidance (ADR 0375)", () => {
  it('every default recipe states what it does, when to choose it and how it is best used', () => {
    const loaded = valid(loadRecipes(defaults()));
    const offered = loaded.brewers.find('mash-in', 'innkeep')?.choices ?? [];
    assert.deepEqual(
      offered.map(({ name }) => name),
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
    for (const { name, description, guidance } of offered) {
      assert.match(description, /\S/, name);
      assert.ok(guidance !== undefined, `${name} has no guidance`);
      for (const [field, text] of Object.entries(guidance)) {
        assert.match(text, /\S{3}/, `${name}: ${field}`);
      }
      assert.deepEqual(Object.keys(guidance).sort(), ['bestUsed', 'chooseWhen', 'notWhen'], name);
    }
  });

  it("pint's guidance says it is not for a change that can reach a lot, however small", () => {
    const loaded = valid(loadRecipes(defaults()));
    const pint = loaded.brewers.find('mash-in', 'innkeep')?.choices?.find((c) => c.name === 'pint');
    const notWhen = pint?.guidance?.notWhen ?? assert.fail('pint has no guidance');
    assert.match(notWhen, /can reach a lot/);
    assert.match(notWhen, /however small/);
    assert.match(notWhen, /deep-brew/);
  });

  it("deep-brew's guidance names pint, the recipe it is compared with, and nip, the one for a change that stays inside its code (ADR 0366, #1877)", () => {
    const loaded = valid(loadRecipes(defaults()));
    const choices = loaded.brewers.find('mash-in', 'innkeep')?.choices ?? [];
    const deep = choices.find((c) => c.name === 'deep-brew')?.guidance;
    assert.ok(deep !== undefined, 'deep-brew has no guidance');
    assert.match(deep.notWhen, /\bpint\b/);
    assert.match(deep.bestUsed, /\bpint\b/);
    assert.match(`${deep.chooseWhen} ${deep.notWhen} ${deep.bestUsed}`, /\bnip\b/i);
  });

  it("pint's guidance names nip, for a change whose effect stays inside the code it changes and needs no separate writers and reviewers (#1877)", () => {
    const loaded = valid(loadRecipes(defaults()));
    const choices = loaded.brewers.find('mash-in', 'innkeep')?.choices ?? [];
    const pint = choices.find((c) => c.name === 'pint')?.guidance;
    assert.ok(pint !== undefined, 'pint has no guidance');
    assert.match(`${pint.chooseWhen} ${pint.notWhen} ${pint.bestUsed}`, /\bnip\b/i);
  });

  it("infection-check's guidance sends an order that is not a report to pint or deep-brew, never to nip (ADR 0366)", () => {
    const loaded = valid(loadRecipes(defaults()));
    const choices = loaded.brewers.find('mash-in', 'innkeep')?.choices ?? [];
    const guidance = choices.find((c) => c.name === 'infection-check')?.guidance;
    assert.ok(guidance !== undefined, 'infection-check has no guidance');
    assert.match(guidance.notWhen, /\bpint\b/);
    assert.doesNotMatch(
      `${guidance.chooseWhen} ${guidance.notWhen} ${guidance.bestUsed}`,
      /\bnip\b/i,
    );
  });
});

describe('a recipe is chosen by what breaks if the change is wrong, not by where its code sits', () => {
  const guidanceOf = (name: string) => {
    const loaded = valid(loadRecipes(defaults()));
    const found = loaded.brewers.find('mash-in', 'innkeep')?.choices?.find((c) => c.name === name);
    return found?.guidance ?? assert.fail(`${name} has no guidance`);
  };
  const read = (...path: string[]) =>
    readFileSync(join(import.meta.dirname, '..', '..', 'defaults', ...path), 'utf8');
  /** A place code can sit in, which says nothing of what a mistake in it does. */
  const place = /a shared path|no caller/;

  it('deep-brew is for a mistake that writes wrongly to GitHub, changes what is filed or merged, loses state or stops every batch', () => {
    const { chooseWhen, notWhen } = guidanceOf('deep-brew');
    for (const harm of [/GitHub/, /filed/, /merged/, /lose recorded state/, /stop every batch/]) {
      assert.match(chooseWhen, harm);
    }
    assert.doesNotMatch(chooseWhen, place);
    assert.match(notWhen, /printed line, even in a loop over every item/);
  });

  it('pint takes a change to what is printed, also when shared code prints it, and not one that can stop every batch', () => {
    const { chooseWhen, notWhen } = guidanceOf('pint');
    assert.match(chooseWhen, /prints/);
    assert.match(chooseWhen, /shared code or a loop over every item/);
    assert.doesNotMatch(`${chooseWhen} ${notWhen}`, place);
    assert.match(notWhen, /stop every batch/);
  });

  it('a mistake that breaks another repository or a public interface is deep-brew, not pint, in every text that chooses or judges a recipe', () => {
    const texts = {
      'deep-brew chooseWhen': guidanceOf('deep-brew').chooseWhen,
      'pint notWhen': guidanceOf('pint').notWhen,
      innkeeper: read('brewers', 'innkeeper.md'),
      brewmaster: read('brewers', 'brewmaster.md'),
      'recipe-fit': read('lenses', 'plan', 'recipe-fit.md'),
    };
    for (const [name, text] of Object.entries(texts)) {
      assert.match(text, /break(ing| in)? another repository or a public interface/, name);
    }
  });

  it('nip does not ask for code that nothing calls', () => {
    const { chooseWhen } = guidanceOf('nip');
    assert.doesNotMatch(chooseWhen, place);
    assert.match(chooseWhen, /only changes what is printed/);
  });

  it('the Innkeeper judges the harm, not the place, and its examples name what a mistake breaks', () => {
    const text = read('brewers', 'innkeeper.md');
    assert.match(text, /\*\*Judge the harm, not the place\.\*\*/);
    assert.match(text, /stop every batch/);
    assert.match(text, /Suggested: pint: a mistake would only/);
    assert.match(text, /Suggested: deep-brew: a mistake would file/);
    assert.doesNotMatch(text, /reaches (all of them|every batch)/);
  });

  it('the Brewmaster and the recipe-fit lens judge a sub-order by the same harms', () => {
    const planner = read('brewers', 'brewmaster.md');
    const lens = read('lenses', 'plan', 'recipe-fit.md');
    assert.match(planner, /the harm a mistake in the sub-order would do/);
    for (const text of [planner, lens]) {
      assert.match(text, /stop(s|ping)? every batch/);
      assert.doesNotMatch(text, place);
    }
  });
});

describe("the recipes input carries each recipe's guidance (ADR 0375)", () => {
  it("a recipe's guidance reaches the Innkeeper's recipes input", () => {
    const loaded = valid(loadRecipes({ ...defaults(), recipes: [stout()] }));
    const text = innkeeperRecipes(loaded);
    assert.match(
      text,
      /^- stout \(brew\): Brews a stout in one step and opens its pull request\.\n {2}Choose when: An order for a stout, poured in one repository\n {2}Not when: An order for a lager\n {2}Best used: With the stout named in the order\n/m,
    );
    // Every recipe offered gets its three lines, pint's and pilot-batch's among them.
    assert.equal(text.match(/^ {2}Not when: /gm)?.length, 10, text);
  });
});

describe("dry-hop in the Innkeeper's recipes (ADR 1510)", () => {
  it('lists dry-hop with when to choose it and when not', () => {
    const text = innkeeperRecipes(valid(loadRecipes(defaults())));
    assert.match(
      text,
      /^- dry-hop \(brew\): Moves, rewrites or shares tests, or cleans up comments and docs, without changing what the code does\n {2}Choose when: No test can fail before the change: the order moves, rewrites or shares tests, or cleans up comments or docs, and changes nothing the code does\.\n {2}Not when: The order fixes a bug, adds or changes behaviour, adds a seam to the code, or refactors src\.\n/m,
    );
  });
});

describe("infection-check in the Innkeeper's recipes", () => {
  const guidanceOf = (name: string) => {
    const loaded = valid(loadRecipes(defaults()));
    const found = loaded.brewers.find('mash-in', 'innkeep')?.choices?.find((c) => c.name === name);
    return found?.guidance ?? assert.fail(`${name} has no guidance`);
  };

  it('is offered for a report that something is wrong that nobody has confirmed, not for a known cause', () => {
    const { chooseWhen, notWhen } = guidanceOf('infection-check');
    assert.match(chooseWhen, /report/);
    assert.match(chooseWhen, /confirm/);
    assert.match(notWhen, /cause/);
  });

  it('lists infection-check with its guidance in the recipes input', () => {
    const text = innkeeperRecipes(valid(loadRecipes(defaults())));
    assert.match(
      text,
      /^- infection-check \(brew\): .+\n {2}Choose when: .+\n {2}Not when: .+\n {2}Best used: .+\n/m,
    );
  });

  it('is named by the notWhen of pint and of deep-brew, for such a report', () => {
    assert.match(guidanceOf('pint').notWhen, /infection-check/);
    assert.match(guidanceOf('deep-brew').notWhen, /infection-check/);
  });
});

describe('a Brewery recipe and its guidance (ADR 0375)', () => {
  it('a Brewery recipe offered without guidance is refused, and the line names the fix', () => {
    const problems = problemsOf({ ...defaults(), recipes: [stout({ guidance: undefined })] });
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(
      problems[0] ?? '',
      /^recipes\/stout\.jsonc: the recipe stout is offered as a choice, so it needs "guidance": add "guidance": \{ "chooseWhen": .*, "notWhen": .*, "bestUsed": .* \}/,
    );
  });

  it("names a recipe offered without guidance at once, beside another recipe's problem", () => {
    const amber = {
      path: 'recipes/amber.jsonc',
      text: JSON.stringify({
        name: 'amber',
        type: 'brew',
        description: 'Brews an amber.',
        guidance: stoutGuidance,
        steps: [
          brewerStep('brew', 'cellarman', { model: 'standard', effort: 'larger' }),
          checkStep('green', 'test', { onFail: { goto: 'nowhere', maxRounds: 1 } }),
          { action: 'openPullRequest' },
        ],
        testFirst: false,
      }),
    };
    const problems = problemsOf({
      ...defaults(),
      recipes: [amber, stout({ guidance: undefined })],
    });
    assert.ok(
      problems.some((line) => line.startsWith('recipes/amber.jsonc: ')),
      problems.join('\n'),
    );
    assert.ok(
      problems.some((line) =>
        line.startsWith('recipes/stout.jsonc: the recipe stout is offered as a choice'),
      ),
      problems.join('\n'),
    );
  });

  it('loads a Brewery recipe that chooses a recipe without guidance, since it is never offered (regression test)', () => {
    const ask = {
      path: 'recipes/ask.jsonc',
      text: JSON.stringify({
        name: 'ask',
        type: 'mash',
        description: 'Asks which recipe brews the order.',
        steps: [
          brewerStep('innkeep', 'innkeeper', {
            model: 'standard',
            effort: 'small',
            chooses: 'recipe',
          }),
        ],
      }),
    };
    const loaded = valid(loadRecipes({ ...defaults(), recipes: [ask] }));
    assert.ok(loaded.recipes.find('ask') !== undefined);
  });

  it('loads a Brewery recipe with guidance and offers it with that guidance', () => {
    const loaded = valid(loadRecipes({ ...defaults(), recipes: [stout()] }));
    const offered = loaded.brewers.find('mash-in', 'innkeep')?.choices ?? [];
    assert.deepEqual(offered.find(({ name }) => name === 'stout')?.guidance, stoutGuidance);
  });

  for (const field of ['chooseWhen', 'notWhen', 'bestUsed'] as const) {
    it(`refuses guidance without ${field}, naming it`, () => {
      const { [field]: _, ...rest } = stoutGuidance;
      const problems = problemsOf({ ...defaults(), recipes: [stout({ guidance: rest })] });
      assert.match(
        problems.join('\n'),
        new RegExp(`^recipes/stout\\.jsonc: ✖ .* → at guidance\\.${field}$`, 'm'),
      );
    });
  }

  it('refuses an empty guidance line, naming it', () => {
    const guidance = { ...stoutGuidance, notWhen: '  ' };
    const problems = problemsOf({ ...defaults(), recipes: [stout({ guidance })] });
    assert.match(
      problems.join('\n'),
      /^recipes\/stout\.jsonc: ✖ Must not be empty → at guidance\.notWhen$/m,
    );
  });

  const breaks: [string, string][] = [
    ['a line feed', '\n'],
    ['a carriage return', '\r'],
    ['a line separator', String.fromCodePoint(0x2028)],
    ['a paragraph separator', String.fromCodePoint(0x2029)],
  ];
  for (const [what, character] of breaks) {
    it(`refuses a guidance line with ${what}, which would forge a line of the input`, () => {
      const guidance = { ...stoutGuidance, chooseWhen: `A stout${character}- lager (brew): x` };
      const problems = problemsOf({ ...defaults(), recipes: [stout({ guidance })] });
      assert.match(
        problems.join('\n'),
        /^recipes\/stout\.jsonc: ✖ Must be one line → at guidance\.chooseWhen$/m,
      );
    });
  }

  it('takes a guidance line of 300 characters and refuses one of 301', () => {
    const line = (length: number) => ({ ...stoutGuidance, bestUsed: 'a'.repeat(length) });
    valid(loadRecipes({ ...defaults(), recipes: [stout({ guidance: line(300) })] }));
    const problems = problemsOf({ ...defaults(), recipes: [stout({ guidance: line(301) })] });
    assert.match(
      problems.join('\n'),
      /^recipes\/stout\.jsonc: ✖ .*300.* → at guidance\.bestUsed$/m,
    );
  });
});
