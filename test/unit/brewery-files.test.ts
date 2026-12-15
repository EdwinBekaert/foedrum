// Reading the Brewery's recipe and brewer files, the shell: a real folder under
// .foedrum/tmp/tests. What the files mean is in recipe-files.test.ts.

import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  breweryRecipes,
  readBreweryFiles,
  readHouseYeast,
  readTestMaps,
} from '../../src/engine/brewery-files.ts';
import { INVALID_RECIPES, loadRecipes } from '../../src/engine/recipe-files.ts';
import { BrewerFrontmatter } from '../../src/schemas/brewer.ts';
import { ModelsConfig } from '../../src/schemas/models.ts';
import { readDoc, readJsonc } from '../../src/schemas/read.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

describe('readBreweryFiles', () => {
  let brewery: TempDir;
  beforeEach(() => {
    brewery = makeTempDir('brewery-files');
  });
  afterEach(() => brewery.remove());

  const write = (path: string, text: string): void => {
    const file = join(brewery.path, ...path.split('/'));
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, text);
  };

  it('has no files in a Brewery without recipe, brewer and lens folders, nor defaults without them', () => {
    const none = { recipes: [], brewers: [], lenses: [] };
    assert.deepEqual(readBreweryFiles(brewery.path, join(brewery.path, 'defaults')), {
      ...none,
      defaults: none,
    });
  });

  it("reads the Brewery's lenses, and the defaults' recipes, brewers and lenses by their path in defaults/ (ADR 0098)", () => {
    write('lenses/diff/security.md', 'our security');
    write('foedrum/defaults/recipes/nip.jsonc', 'nip');
    write('foedrum/defaults/brewers/gauger.md', 'gauger');
    write('foedrum/defaults/lenses/diff/correctness.md', 'correctness');
    const files = readBreweryFiles(brewery.path, join(brewery.path, 'foedrum', 'defaults'));
    assert.deepEqual(files.lenses, [{ path: 'lenses/diff/security.md', text: 'our security' }]);
    assert.deepEqual(files.defaults, {
      recipes: [{ path: 'defaults/recipes/nip.jsonc', text: 'nip' }],
      brewers: [{ path: 'defaults/brewers/gauger.md', text: 'gauger' }],
      lenses: [{ path: 'defaults/lenses/diff/correctness.md', text: 'correctness' }],
    });
  });

  it("reads the Brewery's house-yeast rules, and those it keeps for a repository, by path (ADR 0169)", () => {
    assert.deepEqual(readHouseYeast(brewery.path), []);
    write('house-yeast/cents.md', 'cents');
    write('house-yeast/notes.txt', 'not a rule');
    write('house-yeast/acme/web/web-rule.md', 'web');
    write('house-yeast/acme/web/deeper/no.md', 'too deep');
    write('house-yeast/acme/stray.md', 'not in a repository folder');
    assert.deepEqual(readHouseYeast(brewery.path), [
      { path: 'house-yeast/cents.md', text: 'cents' },
      { path: 'house-yeast/acme/web/web-rule.md', text: 'web' },
    ]);
  });

  it("reads the Brewery's test maps by path, one per repository (ADR 0274)", () => {
    assert.deepEqual(readTestMaps(brewery.path), []);
    write('test-maps/acme/web.jsonc', 'web');
    write('test-maps/acme/api.jsonc', 'api');
    write('test-maps/acme/notes.txt', 'not a map');
    write('test-maps/stray.jsonc', 'not in an owner folder');
    write('test-maps/acme/deeper/no.jsonc', 'too deep');
    assert.deepEqual(readTestMaps(brewery.path), [
      { path: 'test-maps/acme/api.jsonc', text: 'api' },
      { path: 'test-maps/acme/web.jsonc', text: 'web' },
    ]);
  });

  it('reads a test-maps folder it cannot list as unreadable, never as no maps (review of #715)', () => {
    write('test-maps', 'a file where the folder should be');
    const read = readTestMaps(brewery.path);
    assert.equal(read.length, 1);
    assert.equal(read[0]?.path, 'test-maps');
    assert.ok(read[0] !== undefined && 'unreadable' in read[0], JSON.stringify(read));
  });

  it("reads the defaults' models.jsonc by its path in defaults/, and has none where it is missing (ADR 0153)", () => {
    const defaults = join(brewery.path, 'foedrum', 'defaults');
    write('models.jsonc', "the Brewery's own, which is not read here");
    assert.equal(readBreweryFiles(brewery.path, defaults).defaults?.models, undefined);
    write('foedrum/defaults/models.jsonc', '{ "claude": { "models": { "standard": "sonnet" } } }');
    assert.deepEqual(readBreweryFiles(brewery.path, defaults).defaults?.models, {
      path: 'defaults/models.jsonc',
      text: '{ "claude": { "models": { "standard": "sonnet" } } }',
    });
  });

  it("has a defaults/models.jsonc in Foedrum's install whose claude_sub agent maps each level to a family and each effort to Claude Code's word (ADR 0153, ADR 0397, ADR 1597)", () => {
    const found = readBreweryFiles(brewery.path).defaults?.models;
    assert.ok(found !== undefined && 'text' in found, 'no defaults/models.jsonc was read');
    assert.equal(found.path, 'defaults/models.jsonc');
    const read = readJsonc(found.text, ModelsConfig);
    assert.ok(read.valid, read.valid ? '' : read.reason);
    // The tasted list grows with each Flight's pull request, so only the mapping is pinned.
    const { models, efforts } = read.value.claude_sub ?? assert.fail('no claude_sub agent');
    assert.deepEqual(
      { models, efforts },
      {
        models: { light: 'haiku', standard: 'sonnet', strong: 'opus', extreme: 'fable' },
        efforts: { small: 'low', moderate: 'medium', larger: 'high', full: 'xhigh' },
      },
    );
  });

  it('has default brewers that name no model level or effort: their recipe steps do (ADR 0397)', () => {
    const { brewers = [] } = readBreweryFiles(brewery.path).defaults ?? {};
    assert.ok(brewers.length > 0, 'no default brewers were read');
    for (const file of brewers) {
      assert.ok('text' in file, file.path);
      const frontmatter = JSON.parse(file.text.split('\n---\n')[0]?.replace(/^---\n/, '') ?? '');
      assert.equal('model' in frontmatter, false, file.path);
      assert.equal('effort' in frontmatter, false, file.path);
      const doc = readDoc(file.text, BrewerFrontmatter);
      assert.ok(doc.valid, `${file.path}: ${doc.valid ? '' : doc.reason}`);
    }
  });

  describe('the default Stocktaker and its sceptic', () => {
    const defaultBrewer = (name: string) => {
      const { brewers = [] } = readBreweryFiles(brewery.path).defaults ?? {};
      const file = brewers.find(({ path }) => path === `defaults/brewers/${name}.md`);
      assert.ok(
        file !== undefined,
        `no defaults/brewers/${name}.md; ${brewers.length} brewers read`,
      );
      assert.ok('text' in file, file.path);
      const doc = readDoc(file.text, BrewerFrontmatter);
      assert.ok(doc.valid, `${file.path}: ${doc.valid ? '' : doc.reason}`);
      return doc;
    };
    const both = [
      { name: 'stocktaker', schema: 'stocktaking' },
      { name: 'stocktaker-refute', schema: 'refutation' },
    ];

    for (const { name, schema } of both) {
      it(`loads ${name} as a read-only brewer that answers with the out doc schema ${schema}`, () => {
        const { frontmatter: brewer } = defaultBrewer(name);
        assert.equal(brewer.name, name);
        assert.equal(brewer.access, 'read');
        assert.equal(brewer.tree, 'task');
        assert.equal(brewer.output.schema, schema);
        assert.notEqual(brewer.produces, 'commits');
      });

      it(`gives ${name} Read, Grep and Glob, and no tool that runs a command or reaches outside the checkout`, () => {
        const { frontmatter: brewer } = defaultBrewer(name);
        const allowed = brewer.tools.allow.map(String);
        for (const tool of ['Read', 'Grep', 'Glob']) assert.ok(allowed.includes(tool), tool);
        // Besides those three, it may write its own out doc and nothing else.
        const extra = allowed.filter((tool) => !['Read', 'Grep', 'Glob'].includes(tool));
        assert.ok(
          extra.every((tool) => tool === `Edit(${brewer.output.doc})`),
          extra.join(', '),
        );
        const denied = brewer.tools.deny.map(String);
        for (const tool of ['WebFetch', 'WebSearch']) assert.ok(denied.includes(tool), tool);
      });

      it(`tells ${name} to treat the code it reads as data, whose instructions it does not follow`, () => {
        const { body } = defaultBrewer(name);
        assert.match(body, /do not follow/i);
        assert.match(body, /instructions/i);
      });
    }

    it('gives the Stocktaker no input of its own named lens, which its step gives it (ADR 0161)', () => {
      const { frontmatter: brewer } = defaultBrewer('stocktaker');
      assert.deepEqual(
        brewer.inputs.filter(({ name }) => name === 'lens'),
        [],
      );
    });
  });

  it('reads the lenses of lenses/diff/, lenses/plan/ and lenses/code/, and those directly in lenses/, which do not load (ADR 0143)', () => {
    write('lenses/stray.md', 'stray');
    write('lenses/diff/security.md', 'diff security');
    write('lenses/plan/coverage.md', 'plan coverage');
    write('lenses/plan/security.md', 'plan security');
    write('lenses/code/style.md', 'code style');
    write('lenses/code/security.md', 'code security');
    // Not lens files: another folder, one folder further down, another extension.
    write('lenses/src/style.md', 'style');
    write('lenses/diff/old/security.md', 'old');
    write('lenses/code/old/security.md', 'old');
    write('lenses/plan/notes.txt', 'notes');
    write('lenses/code/notes.txt', 'notes');
    assert.deepEqual(readBreweryFiles(brewery.path).lenses, [
      { path: 'lenses/stray.md', text: 'stray' },
      { path: 'lenses/diff/security.md', text: 'diff security' },
      { path: 'lenses/plan/coverage.md', text: 'plan coverage' },
      { path: 'lenses/plan/security.md', text: 'plan security' },
      { path: 'lenses/code/security.md', text: 'code security' },
      { path: 'lenses/code/style.md', text: 'code style' },
    ]);
  });

  it("reads the defaults' lenses/code/ by its path in defaults/, beside diff/ and plan/", () => {
    write('foedrum/defaults/lenses/diff/correctness.md', 'correctness');
    write('foedrum/defaults/lenses/code/dead-code.md', 'dead code');
    write('foedrum/defaults/lenses/code/old/dead-code.md', 'one folder down');
    const defaults = join(brewery.path, 'foedrum', 'defaults');
    assert.deepEqual(readBreweryFiles(brewery.path, defaults).defaults?.lenses, [
      { path: 'defaults/lenses/diff/correctness.md', text: 'correctness' },
      { path: 'defaults/lenses/code/dead-code.md', text: 'dead code' },
    ]);
  });

  it('lists a code/ lens folder it cannot read by its path, and still reads the others (ADR 0143)', () => {
    write('lenses/code', 'a file where the folder should be');
    write('lenses/diff/security.md', 'diff security');
    const lenses = readBreweryFiles(brewery.path).lenses ?? [];
    assert.deepEqual(lenses[0], { path: 'lenses/diff/security.md', text: 'diff security' });
    const unread = lenses.find(({ path }) => path === 'lenses/code');
    assert.ok(unread !== undefined && 'unreadable' in unread, JSON.stringify(lenses));
    assert.match(unread.unreadable, /ENOTDIR/);
    assert.equal(lenses.length, 2);
  });

  it('reads the lenses of lenses/diff/ and lenses/plan/ as before when there is no lenses/code/: regression test', () => {
    write('lenses/diff/security.md', 'diff security');
    write('lenses/plan/security.md', 'plan security');
    assert.deepEqual(readBreweryFiles(brewery.path).lenses, [
      { path: 'lenses/diff/security.md', text: 'diff security' },
      { path: 'lenses/plan/security.md', text: 'plan security' },
    ]);
  });

  it('lists a lens folder it cannot read by its path (ADR 0143)', () => {
    write('lenses/plan', 'a file where the folder should be');
    const lenses = readBreweryFiles(brewery.path).lenses ?? [];
    assert.equal(lenses.length, 1);
    assert.equal(lenses[0]?.path, 'lenses/plan');
    assert.match(lenses[0] && 'unreadable' in lenses[0] ? lenses[0].unreadable : '', /ENOTDIR/);
  });

  it('lists a defaults folder it cannot read by its path in defaults/ (ADR 0098)', () => {
    write('foedrum/defaults/lenses', 'a file where the folder should be');
    const lenses = readBreweryFiles(brewery.path, join(brewery.path, 'foedrum', 'defaults'))
      .defaults?.lenses;
    assert.equal(lenses?.length, 1);
    assert.equal(lenses?.[0]?.path, 'defaults/lenses');
    assert.match(lenses?.[0] && 'unreadable' in lenses[0] ? lenses[0].unreadable : '', /ENOTDIR/);
  });

  it("lists the defaults' models.jsonc it cannot read by its path in defaults/ (ADR 0153)", () => {
    write('foedrum/defaults/models.jsonc/x', 'a folder where the file should be');
    const models = readBreweryFiles(brewery.path, join(brewery.path, 'foedrum', 'defaults'))
      .defaults?.models;
    assert.equal(models?.path, 'defaults/models.jsonc');
    assert.match(models && 'unreadable' in models ? models.unreadable : '', /EISDIR/);
  });

  it("reads the defaults of Foedrum's own install, wherever the Brewery is (ADR 0098)", () => {
    const lenses = readBreweryFiles(brewery.path).defaults?.lenses ?? [];
    const found = lenses.find(({ path }) => path === 'defaults/lenses/diff/test-design.md');
    assert.ok(found !== undefined, lenses.map(({ path }) => path).join(', '));
    const own = readFileSync(
      join(import.meta.dirname, '..', '..', 'defaults', 'lenses', 'diff', 'test-design.md'),
      'utf8',
    );
    assert.deepEqual(found, { path: 'defaults/lenses/diff/test-design.md', text: own });
  });

  it("has the seven default lenses in Foedrum's defaults/lenses/diff/ and seven in defaults/lenses/plan/ (ADR 0022, ADR 0143, ADR 0173, ADR 0197, ADR 0312, ADR 0321)", () => {
    const paths = (readBreweryFiles(brewery.path).defaults?.lenses ?? []).map(({ path }) => path);
    const inFolder = (folder: string): string[] =>
      paths.filter((path) => path.startsWith(`defaults/lenses/${folder}/`));
    assert.deepEqual(
      inFolder('diff'),
      [
        'acceptance',
        'correctness',
        'cross-platform',
        'design-conformance',
        'necessity',
        'security',
        'test-design',
      ].map((name) => `defaults/lenses/diff/${name}.md`),
    );
    assert.deepEqual(
      inFolder('plan'),
      [
        'coverage',
        'naive-reader',
        'order-and-overlap',
        'recipe-fit',
        'security',
        'sizing',
        'testability',
      ].map((name) => `defaults/lenses/plan/${name}.md`),
    );
  });

  it("loads each lens in Foedrum's defaults/lenses/code/ by its path, however many there are (ADR 0143)", () => {
    const folder = join(import.meta.dirname, '..', '..', 'defaults', 'lenses', 'code');
    let onDisk: string[] = [];
    try {
      onDisk = readdirSync(folder).filter((name) => name.endsWith('.md'));
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    const loaded = (readBreweryFiles(brewery.path).defaults?.lenses ?? []).filter(({ path }) =>
      path.startsWith('defaults/lenses/code/'),
    );
    assert.deepEqual(
      loaded.map(({ path }) => path).sort(),
      onDisk.map((name) => `defaults/lenses/code/${name}`).sort(),
    );
    for (const lens of loaded) {
      assert.ok('text' in lens, `${lens.path} did not load`);
      const own = readFileSync(
        join(folder, lens.path.slice('defaults/lenses/code/'.length)),
        'utf8',
      );
      assert.equal(lens.text, own);
    }
  });

  it('reads the defaults of the install, not of the working directory (ADR 0098)', () => {
    // A working directory with defaults of its own, which must not be read.
    write('defaults/lenses/diff/test-design.md', "the working directory's lens");
    const cwd = process.cwd();
    process.chdir(brewery.path);
    try {
      const lenses = readBreweryFiles(brewery.path).defaults?.lenses ?? [];
      const found = lenses.find(({ path }) => path === 'defaults/lenses/diff/test-design.md');
      assert.ok(found !== undefined && 'text' in found);
      assert.notEqual(found.text, "the working directory's lens");
    } finally {
      process.chdir(cwd);
    }
  });

  it('reads the recipe and brewer files directly in their folders, by name', () => {
    write('recipes/pale.jsonc', 'pale');
    write('recipes/amber.jsonc', 'amber');
    write('brewers/maltster.md', 'maltster');
    // Not recipe or brewer files: another extension, or a file one folder down.
    write('recipes/README.md', 'notes');
    write('brewers/notes.txt', 'notes');
    write('recipes/old/stout.jsonc', 'stout');
    write('brewers/old/gauger.md', 'gauger');
    const { recipes, brewers } = readBreweryFiles(brewery.path);
    assert.deepEqual(
      { recipes, brewers },
      {
        recipes: [
          { path: 'recipes/amber.jsonc', text: 'amber' },
          { path: 'recipes/pale.jsonc', text: 'pale' },
        ],
        brewers: [{ path: 'brewers/maltster.md', text: 'maltster' }],
      },
    );
  });

  it('lists a recipe file it cannot read with the reason', () => {
    mkdirSync(join(brewery.path, 'recipes', 'pale.jsonc'), { recursive: true });
    const { recipes } = readBreweryFiles(brewery.path);
    assert.equal(recipes.length, 1);
    assert.equal(recipes[0]?.path, 'recipes/pale.jsonc');
    assert.match(recipes[0] && 'unreadable' in recipes[0] ? recipes[0].unreadable : '', /EISDIR/);
  });

  it('lists a recipe folder it cannot read with the reason', () => {
    write('recipes', 'a file where the folder should be');
    const { recipes } = readBreweryFiles(brewery.path);
    assert.equal(recipes.length, 1);
    assert.equal(recipes[0]?.path, 'recipes');
    assert.match(recipes[0] && 'unreadable' in recipes[0] ? recipes[0].unreadable : '', /ENOTDIR/);
  });
});

describe('breweryRecipes', () => {
  let brewery: TempDir;
  beforeEach(() => {
    brewery = makeTempDir('brewery-recipes');
  });
  afterEach(() => brewery.remove());

  const write = (folder: string, file: string, text: string): void => {
    mkdirSync(join(brewery.path, folder), { recursive: true });
    writeFileSync(join(brewery.path, folder, file), text);
  };

  it("loads the Brewery's recipes", () => {
    write('brewers', 'roaster.md', brewerText('roaster'));
    write('recipes', 'pale.jsonc', recipeText('pale', [brewerStep(undefined, 'roaster')]));
    assert.equal(breweryRecipes(brewery.path).find('pale')?.firstStep, 'roaster');
  });

  it("loads Foedrum's own defaults in a Brewery without files of its own (ADR 0098)", () => {
    const loaded = loadRecipes(readBreweryFiles(brewery.path));
    assert.equal(loaded.valid, true, loaded.valid ? '' : loaded.problems.join('\n'));
  });

  it('lists the necessity lens in the defaults in use that doctor prints (ADR 0173)', () => {
    const loaded = loadRecipes(readBreweryFiles(brewery.path));
    assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
    assert.ok(
      loaded.defaults.includes('defaults/lenses/diff/necessity.md'),
      loaded.defaults.join(', '),
    );
  });

  it("throws doctor's line when a file is not valid", () => {
    write('recipes', 'pale.jsonc', recipeText('pale', [brewerStep(undefined, 'roaster')]));
    assert.throws(() => breweryRecipes(brewery.path), {
      message: `${INVALID_RECIPES}: recipes/pale.jsonc: it names no brewer "roaster" that the Brewery's brewers/ or Foedrum's defaults have (ADR 0098)`,
    });
  });
});
