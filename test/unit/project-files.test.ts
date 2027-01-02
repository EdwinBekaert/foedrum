// A repository's own files over the Brewery's and the default's: the closest file of a name wins,
// for that repository only, a broken one makes only its project broken, and a project's recipe may
// not use what reaches past its order.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadProjects, type ProjectFiles } from '../../src/engine/project-files.ts';
import type { BreweryFile, BreweryFiles, LoadedRecipes } from '../../src/engine/recipe-files.ts';
import { shelfOf } from '../../src/engine/shelf.ts';
import type { StepAgents } from '../../src/engine/step-agents.ts';
import type { TurnedOff } from '../../src/schemas/brewery-config.ts';
import {
  brewerFile as brewer,
  recipeFile as recipe,
  writerFile,
} from '../helpers/brewery-files.ts';
import { about, ownFiles, project, valid } from '../helpers/project-files.ts';
import { brewerStep, checkStep } from '../helpers/recipe-steps.ts';
import { lensFile, tastedRecipe, tasterFile } from '../helpers/shelf.ts';

const APP = 'owner/app';
const SITE = 'owner/site';
const app = { repo: APP };

const asDefault = (file: BreweryFile): BreweryFile => ({ ...file, path: `defaults/${file.path}` });
const inputFrom = (lens: string) => ({
  inputs: [{ name: 'checks', from: `lens:${lens}`, trusted: false }],
});
const writes = { brewers: [brewer('maltster')] };

/** The Brewery: `pale`, which builds and tastes through `diff/malt`. */
const house: BreweryFiles = {
  recipes: [tastedRecipe('pale', 'brewmaster', 'diff/malt')],
  brewers: [writerFile('brewmaster'), tasterFile, brewer('maltster')],
  lenses: [lensFile('diff/malt', 'The Brewery minds the malt.\n')],
};

const loadsFor = (
  projects: Record<string, ProjectFiles>,
  settings: { turnedOff?: TurnedOff; unsandboxed?: boolean } = {},
  brewery: BreweryFiles = house,
) => loadProjects(brewery, new Map(Object.entries(projects)), { unsandboxed: false, ...settings });

describe('loadProjects: the closest file of a name wins', () => {
  it("takes the project's lens before the Brewery's and the default's", () => {
    const brewery = {
      ...house,
      defaults: {
        lenses: [asDefault(lensFile('diff/malt', 'The default minds the malt.\n'))],
      },
    };
    const own = ownFiles({ lenses: [lensFile('diff/malt', 'The project minds the malt.\n')] });
    const loaded = valid(loadsFor({ [APP]: own }, {}, brewery)(app));
    const expected = {
      name: 'diff/malt',
      path: '.foedrum/lenses/diff/malt.md',
      text: 'The project minds the malt.\n',
    };
    assert.deepEqual(loaded.brewers.lens?.('diff/malt', app), expected);
    assert.deepEqual(loaded.brewers.find('pale', 'taste', app)?.lenses?.get('diff/malt'), expected);
  });

  it('replaces the closest recipe of its name whole', () => {
    const only = [brewerStep('only', 'maltster')];
    const brewery = {
      ...house,
      recipes: [
        tastedRecipe('pale', 'brewmaster', 'diff/malt'),
        recipe('stout', only, { concurrency: 2 }),
      ],
      defaults: { recipes: [asDefault(recipe('porter', only, { concurrency: 3 }))] },
    };
    const mine = [brewerStep('mine', 'maltster')];
    const own = ownFiles({ recipes: [recipe('stout', mine), recipe('porter', mine)] });
    const { recipes } = valid(loadsFor({ [APP]: own }, {}, brewery)(app));
    for (const name of ['stout', 'porter']) {
      const found = recipes.find(name, app);
      assert.deepEqual(found?.steps, ['mine'], name);
      assert.equal(found?.concurrency, undefined, name);
    }
    assert.deepEqual(recipes.find('pale', app)?.steps, ['brew', 'taste', 'open-pull-request']);
  });

  it('replaces the closest brewer of its name whole', () => {
    const steps = [brewerStep('first', 'maltster'), brewerStep('second', 'packager')];
    const brewery = {
      recipes: [recipe('stout', steps)],
      brewers: [brewer('maltster', { maxAttempts: 5 }, 'The Brewery malts.')],
      defaults: {
        brewers: [asDefault(brewer('packager', { maxAttempts: 5 }, 'The default packs.'))],
      },
    };
    const own = ownFiles({
      brewers: [
        brewer('maltster', {}, 'The project malts.'),
        brewer('packager', {}, 'The project packs.'),
      ],
    });
    const { brewers } = valid(loadsFor({ [APP]: own }, {}, brewery)(app));
    for (const [step, body] of [
      ['first', 'The project malts.'],
      ['second', 'The project packs.'],
    ] as const) {
      const found = brewers.find('stout', step, app);
      assert.equal(found?.instructions.trim(), body);
      // The project's file names none, so it has its own default, not the replaced file's 5.
      assert.equal(found?.brewer.maxAttempts, 2);
    }
  });

  it('adds a recipe, a brewer and a lens under a new name', () => {
    const own = ownFiles({
      recipes: [tastedRecipe('mild', 'cooper', 'diff/yeast')],
      brewers: [writerFile('cooper')],
      lenses: [lensFile('diff/yeast', 'Mind the yeast.\n')],
    });
    const loaded = valid(loadsFor({ [APP]: own })(app));
    assert.equal(loaded.brewers.find('mild', 'brew', app)?.brewer.name, 'cooper');
    assert.equal(loaded.brewers.lens?.('diff/yeast', app)?.text, 'Mind the yeast.\n');
    assert.deepEqual(loaded.recipes.find('pale', app)?.steps, [
      'brew',
      'taste',
      'open-pull-request',
    ]);
  });
});

describe('loadProjects: what the Brewery turned off stays off', () => {
  it('keeps a recipe off when a project has a file of its name', () => {
    const brewery = {
      ...house,
      recipes: [...house.recipes, recipe('stout', [brewerStep('only', 'maltster')])],
    };
    const own = ownFiles({ recipes: [recipe('stout', [brewerStep('mine', 'maltster')])] });
    const turnedOff = { recipes: ['stout'] };
    const loaded = valid(loadsFor({ [APP]: own }, { turnedOff }, brewery)(app));
    assert.match(loaded.recipes.turnedOff?.('stout', app) ?? '', /turned the recipe stout off/);
    const offered = shelfOf(loaded, turnedOff).offers('recipe', app);
    assert.deepEqual([...offered].sort(), ['pale']);
    // A batch already on it goes on with the project's file.
    assert.deepEqual(loaded.recipes.find('stout', app)?.steps, ['mine']);
  });

  it('keeps a recipe off for another repository and for an order with no single repository', () => {
    const brewery = {
      ...house,
      recipes: [...house.recipes, recipe('stout', [brewerStep('only', 'maltster')])],
    };
    const turnedOff = { recipes: ['stout'] };
    const load = loadsFor({ [APP]: ownFiles(writes) }, { turnedOff }, brewery);
    for (const asked of [{ repo: SITE }, {}]) {
      const { recipes } = valid(load(asked));
      assert.match(recipes.turnedOff?.('stout', asked) ?? '', /turned the recipe stout off/);
    }
  });

  it('keeps a brewer off when a project has a file of its name', () => {
    const turnedOff = { recipes: ['stout'], brewers: ['packager'] };
    const own = ownFiles({
      recipes: [recipe('stout', [brewerStep('pack', 'packager')])],
      brewers: [brewer('packager', {}, 'The project packs.')],
    });
    const loaded = valid(loadsFor({ [APP]: own }, { turnedOff })(app));
    assert.equal(
      loaded.brewers.find('stout', 'pack', app)?.instructions.trim(),
      'The project packs.',
    );
    const offered = shelfOf(loaded, turnedOff).offers('brewer', app);
    assert.deepEqual([...offered].sort(), ['brewmaster', 'maltster', 'taster']);
  });

  it('keeps a lens off when a project has a file of its name', () => {
    const turnedOff = { lenses: ['diff/hops'] };
    const own = ownFiles({ lenses: [lensFile('diff/hops', 'The project minds the hops.\n')] });
    const loaded = valid(loadsFor({ [APP]: own }, { turnedOff })(app));
    assert.equal(loaded.brewers.lens?.('diff/hops', app)?.text, 'The project minds the hops.\n');
    assert.deepEqual(shelfOf(loaded, turnedOff).offers('lens', app), ['diff/malt']);
  });

  it('breaks a project recipe that needs a brewer turned off, naming both', () => {
    const own = ownFiles({ recipes: [recipe('mild', [brewerStep('only', 'maltster')])] });
    const load = loadsFor({ [APP]: own }, { turnedOff: { brewers: ['maltster'] } });
    assert.match(about(load(app), '.foedrum/recipes/mild.jsonc'), /maltster/);
  });

  it('breaks a project recipe that needs a brewer turned off, though the project has its file', () => {
    const own = ownFiles({
      recipes: [recipe('mild', [brewerStep('only', 'maltster')])],
      brewers: [brewer('maltster', {}, 'The project malts.')],
    });
    const load = loadsFor({ [APP]: own }, { turnedOff: { brewers: ['maltster'] } });
    assert.match(about(load(app), '.foedrum/recipes/mild.jsonc'), /maltster/);
  });

  /** The Brewery with a `diff/hops` lens beside its own, for a test to turn off. */
  const hopped = {
    ...house,
    lenses: [...(house.lenses ?? []), lensFile('diff/hops', 'Mind the hops.\n')],
  };
  const hopsOff = { turnedOff: { lenses: ['diff/hops'] } };

  it('breaks a project recipe whose step needs a lens turned off, naming both', () => {
    const own = ownFiles({ recipes: [tastedRecipe('mild', 'brewmaster', 'diff/hops')] });
    const load = loadsFor({ [APP]: own }, hopsOff, hopped);
    assert.match(about(load(app), '.foedrum/recipes/mild.jsonc'), /diff\/hops/);
  });

  it('breaks a project recipe that needs a lens turned off, though the project has its file', () => {
    const own = ownFiles({
      recipes: [tastedRecipe('mild', 'brewmaster', 'diff/hops')],
      lenses: [lensFile('diff/hops', 'The project minds the hops.\n')],
    });
    const load = loadsFor({ [APP]: own }, hopsOff, hopped);
    assert.match(about(load(app), '.foedrum/recipes/mild.jsonc'), /diff\/hops/);
  });

  it('breaks a project recipe whose brewer reads a lens turned off, naming both', () => {
    const own = ownFiles({
      recipes: [recipe('mild', [brewerStep('only', 'cooper')])],
      brewers: [brewer('cooper', inputFrom('diff/hops'))],
      lenses: [lensFile('diff/hops', 'Mind the hops.\n')],
    });
    const load = loadsFor({ [APP]: own }, { turnedOff: { lenses: ['diff/hops'] } });
    assert.match(about(load(app), '.foedrum/recipes/mild.jsonc'), /diff\/hops/);
  });
});

describe("loadProjects: a repository's files are its own", () => {
  const lensOf = (text: string): ProjectFiles =>
    ownFiles({ lenses: [lensFile('diff/malt', text)] });
  const projects = { [SITE]: lensOf('The site.\n'), [APP]: lensOf('The app.\n') };

  it("never gives a repository's files for another repository", () => {
    const load = loadsFor(projects);
    const text = (repo: string) => valid(load({ repo })).brewers.lens?.('diff/malt')?.text;
    assert.deepEqual([APP, SITE, 'owner/other'].map(text), [
      'The app.\n',
      'The site.\n',
      'The Brewery minds the malt.\n',
    ]);
  });

  it("never gives a repository's files for an order with no single repository", () => {
    const own = ownFiles({
      recipes: [recipe('mild', [brewerStep('only', 'maltster')])],
      lenses: [lensFile('diff/malt', 'The app.\n')],
    });
    const loaded = valid(loadsFor({ [APP]: own })({}));
    assert.equal(loaded.brewers.lens?.('diff/malt')?.text, 'The Brewery minds the malt.\n');
    assert.equal(loaded.recipes.find('mild'), undefined);
  });
});

describe('loadProjects: a file that does not load', () => {
  const sound = ownFiles({ recipes: [recipe('mild', [brewerStep('only', 'maltster')])] });
  /** The Brewery's own load and another project's, which a broken project leaves as they were. */
  const assertOthersLoad = (load: ReturnType<typeof loadsFor>) => {
    assert.deepEqual(valid(load({})).recipes.find('pale')?.steps, [
      'brew',
      'taste',
      'open-pull-request',
    ]);
    assert.deepEqual(valid(load({ repo: SITE })).recipes.find('mild')?.steps, ['only']);
  };

  it('makes only its project broken, naming each file and what is wrong', () => {
    const own = ownFiles({
      recipes: [recipe('bad', [brewerStep('only', 'nobody')])],
      brewers: [{ path: 'brewers/torn.md', text: 'No frontmatter.\n' }],
    });
    const load = loadsFor({ [APP]: own, [SITE]: sound });
    const loaded = load(app);
    assert.match(about(loaded, '.foedrum/recipes/bad.jsonc'), /nobody/);
    assert.match(about(loaded, '.foedrum/brewers/torn.md'), /---/);
    assertOthersLoad(load);
  });

  it("makes its project broken when the reader refused it, not falling back to the Brewery's", () => {
    const path = '.foedrum/lenses/diff/malt.md';
    const own = project({ lenses: [{ path, unreadable: 'it is a link' }] });
    const load = loadsFor({ [APP]: own, [SITE]: sound });
    assert.equal(about(load(app), path), 'it is a link');
    assertOthersLoad(load);
  });
});

describe("loadProjects: what a project's recipe may not use", () => {
  const malted = brewerStep('malt', 'maltster');
  const cropper = brewer('cropper', { output: { doc: 'crop.md', schema: 'learningList' } });
  /** The load of a project that holds the recipes, beside the Brewery's. */
  const loadOf = (recipes: BreweryFile[], unsandboxed = false): LoadedRecipes =>
    loadsFor({ [APP]: ownFiles({ recipes, brewers: [cropper] }) }, { unsandboxed })(app);
  const file = (name: string): string => `.foedrum/recipes/${name}.jsonc`;
  /** A step of a check Foedrum owns. */
  const ownCheck = (check: 'systemRun' | 'measureText') => ({ id: 'read', check });

  it('refuses any action but openPullRequest, naming the action', () => {
    const actions = [
      { action: 'archive' },
      { action: 'deleteArchives', olderThan: '180d' },
      { action: 'deleteTemporary', olderThan: '2d' },
      { action: 'writeLearnings' },
      { action: 'writeReport' },
      { action: 'writeFindings' },
    ];
    const loaded = loadOf(actions.map((step, i) => recipe(`r${i}`, [malted, step])));
    for (const [i, { action }] of actions.entries()) {
      assert.match(about(loaded, file(`r${i}`)), new RegExp(action));
    }
  });

  it('refuses a prove step, naming the step', () => {
    const steps = [
      brewerStep('crop', 'cropper', { chooses: 'proposals' }),
      { id: 'try-rules', prove: 'crop' },
    ];
    assert.match(about(loadOf([recipe('learn', steps)]), file('learn')), /try-rules/);
  });

  it('refuses the check systemRun or measureText, naming the check', () => {
    const loaded = loadOf(
      (['systemRun', 'measureText'] as const).map((check, i) =>
        recipe(`r${i}`, [malted, ownCheck(check)]),
      ),
    );
    assert.match(about(loaded, file('r0')), /systemRun/);
    assert.match(about(loaded, file('r1')), /measureText/);
  });

  it('refuses a literal command where checks run outside the sandbox', () => {
    const command = { run: 'make all' };
    const loaded = loadOf(
      [
        recipe('alone', [malted, checkStep('compile-step', command)]),
        recipe('listed', [malted, checkStep('compile-step', ['test', command])]),
      ],
      true,
    );
    assert.match(about(loaded, file('alone')), /compile-step/);
    assert.match(about(loaded, file('listed')), /compile-step/);
  });

  it('takes a literal command where checks run in the sandbox', () => {
    const steps = [malted, checkStep('compile-step', ['test', { run: 'make all' }])];
    const { checks } = valid(loadOf([recipe('built', steps)]));
    assert.deepEqual(checks.find('built', 'compile-step', app), ['test', { run: 'make all' }]);
  });

  it('takes a named check where checks run outside the sandbox', () => {
    const steps = [malted, checkStep('compile-step', 'test')];
    const { checks } = valid(loadOf([recipe('checked', steps)], true));
    assert.deepEqual(checks.find('checked', 'compile-step', app), ['test']);
  });

  it('refuses an interactive step, naming the step', () => {
    const talking = brewerStep('talk-it-through', 'maltster', {
      interactive: true,
      prompt: 'Plan it with me.',
    });
    assert.match(about(loadOf([recipe('mild', [talking])]), file('mild')), /talk-it-through/);
  });

  it("lets the Brewery's own recipes use what a project's may not", () => {
    const talking = brewerStep('talk', 'maltster', { interactive: true, prompt: 'Plan it.' });
    const brewery = {
      ...house,
      recipes: [
        recipe('racked', [malted, { action: 'archive' }]),
        recipe('learn', [
          brewerStep('crop', 'cropper', { chooses: 'proposals' }),
          { id: 'try-rules', prove: 'crop' },
        ]),
        recipe('system', [malted, ownCheck('systemRun')]),
        recipe('measured', [malted, ownCheck('measureText')]),
        recipe('built', [malted, checkStep('compile-step', { run: 'make all' })]),
        recipe('talked', [talking]),
      ],
      brewers: [...house.brewers, cropper],
    };
    const own = ownFiles(writes);
    const { recipes } = valid(loadsFor({ [APP]: own }, { unsandboxed: true }, brewery)(app));
    for (const name of ['racked', 'learn', 'system', 'measured', 'built', 'talked']) {
      assert.ok(recipes.find(name, app) !== undefined, name);
    }
  });
});

describe("loadProjects: a project's brewer", () => {
  const own = (file: BreweryFile): ProjectFiles =>
    ownFiles({ recipes: [recipe('mild', [brewerStep('only', 'cooper')])], brewers: [file] });

  it('loads with tools outside permissionCeiling', () => {
    const allow = ['read', 'run(curl *)'];
    const loaded = valid(loadsFor({ [APP]: own(brewer('cooper', { tools: { allow } })) })(app));
    assert.deepEqual(loaded.brewers.find('mild', 'only', app)?.brewer.tools.allow, allow);
  });

  it('loads when it drops rules of the brewer it replaces', () => {
    const rules = '## Rules\n\n- **Never push.** A person pushes.';
    const brewery = { ...house, brewers: [...house.brewers, brewer('cooper', {}, rules)] };
    const replacing = own(brewer('cooper', {}, 'Do as you like.'));
    const loaded = valid(loadsFor({ [APP]: replacing }, {}, brewery)(app));
    assert.equal(loaded.brewers.find('mild', 'only', app)?.instructions.trim(), 'Do as you like.');
  });
});

describe("loadProjects: a project's step and the Brewery's agent", () => {
  /** The Brewery's agent, which a step that names none runs on: no model for extreme, no full. */
  const stepAgents: StepAgents = {
    agents: {
      house: {
        kind: 'claude' as const,
        models: { light: 'm-light', standard: 'm-standard', strong: 'm-strong' },
        efforts: { small: 'low', moderate: 'medium', larger: 'high' },
        tasted: [],
      },
    },
    fallback: 'house',
  };
  const loadOf = (fields: Parameters<typeof brewerStep>[2]) =>
    loadProjects(
      house,
      new Map([
        [APP, ownFiles({ recipes: [recipe('mild', [brewerStep('only', 'maltster', fields)])] })],
      ]),
      { unsandboxed: false, stepAgents },
    )(app);

  it("breaks a project whose step names no agent and a level or effort the Brewery's agent lacks", () => {
    const problems = about(
      loadOf({ model: 'extreme', effort: 'full' }),
      '.foedrum/recipes/mild.jsonc',
    );
    assert.match(problems, /step "only".*level "extreme".*"house"/);
    assert.match(problems, /step "only".*effort "full".*"house"/);
  });

  it("takes a project's step that names no agent and that the Brewery's agent can run", () => {
    const { recipes } = valid(loadOf({ model: 'strong', effort: 'larger' }));
    assert.deepEqual(recipes.find('mild', app)?.steps, ['only']);
  });

  it("does not break a project over a Brewery step the Brewery's agent cannot run", () => {
    const stout = recipe('stout', [
      brewerStep('only', 'maltster', { model: 'extreme', effort: 'full' }),
    ]);
    const mild = recipe('mild', [brewerStep('only', 'maltster')]);
    const load = loadProjects(
      { ...house, recipes: [...house.recipes, stout] },
      new Map([[APP, ownFiles({ recipes: [mild] })]]),
      { unsandboxed: false, stepAgents },
    );
    assert.deepEqual(valid(load(app)).recipes.find('mild', app)?.steps, ['only']);
  });
});

describe("loadProjects: what else breaks a project's load", () => {
  it('reports a linked recipe and one that does not parse once each', () => {
    const linked = '.foedrum/recipes/linked.jsonc';
    const torn = '.foedrum/recipes/torn.jsonc';
    const own = project({
      recipes: [
        { path: linked, unreadable: 'it is a link' },
        { path: torn, text: '{' },
      ],
    });
    const loaded = loadsFor({ [APP]: own })(app);
    assert.equal(about(loaded, linked), 'it is a link');
    assert.ok(about(loaded, torn) !== '');
    assert.equal(!loaded.valid && loaded.problems.length, 2);
  });

  it('breaks a project whose brewer brings a lens turned off into a Brewery recipe', () => {
    const brewery = {
      ...house,
      lenses: [...(house.lenses ?? []), lensFile('diff/hops', 'Mind the hops.\n')],
    };
    const own = ownFiles({ brewers: [writerFile('brewmaster', inputFrom('diff/hops'))] });
    const load = loadsFor({ [APP]: own }, { turnedOff: { lenses: ['diff/hops'] } }, brewery);
    const problems = about(load(app), '.foedrum/brewers/brewmaster.md');
    assert.match(problems, /recipe pale at step "brew" needs the lens diff\/hops/);
    assert.deepEqual(valid(load({})).turnedOffProblems, []);
  });
});
