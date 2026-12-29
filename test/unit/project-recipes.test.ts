// The recipes a command reads over the files of a repository's own `.foedrum/` folder: what the
// registry of files read keeps, and the Brewery's recipes with those files on top. Pure: a Brewery's
// folder in the checkout and files in memory, no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { projectRecipes } from '../../src/engine/brewery-files.ts';
import { projectReads } from '../../src/engine/project-shelf.ts';
import { brewerText, recipeText } from '../helpers/brewery-files.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const WEB = 'acme/web';
const COMMIT = 'a'.repeat(40);
const own = {
  recipes: [
    {
      path: '.foedrum/recipes/lager.jsonc',
      text: recipeText('lager', [brewerStep(undefined, 'roaster')]),
    },
  ],
  brewers: [],
  lenses: [],
};

describe('the files read of a repository', () => {
  it('keeps the files and the failures by repository in any case and commit, until cleared', () => {
    const reads = projectReads();
    reads.set(WEB, COMMIT, own);
    reads.fail(WEB, 'b'.repeat(40), 'not a tree object');

    assert.equal(reads.get('Acme/Web', COMMIT), own);
    assert.equal(reads.failed(WEB, 'b'.repeat(40)), 'not a tree object');

    reads.clear();

    assert.equal(reads.get(WEB, COMMIT), undefined);
    assert.equal(reads.failed(WEB, 'b'.repeat(40)), undefined);
  });

  it('forgets a failure once the files are read', () => {
    const reads = projectReads();
    reads.fail(WEB, COMMIT, 'git could not run');
    reads.set(WEB, COMMIT, own);

    assert.equal(reads.failed(WEB, COMMIT), undefined);
  });
});

describe('projectRecipes', () => {
  let brewery: TempDir;
  beforeEach(() => {
    brewery = makeTempDir('project-recipes');
    mkdirSync(join(brewery.path, 'brewers'));
    writeFileSync(join(brewery.path, 'brewers', 'roaster.md'), brewerText('roaster'));
  });
  afterEach(() => brewery.remove());

  const recipes = (counts: boolean, reads = projectReads()) =>
    projectRecipes(brewery.path, { reads, counts: () => counts, unsandboxed: false });

  it("finds a recipe only the repository has at the commit its files were read at, and the Brewery's at none", () => {
    const reads = projectReads();
    reads.set(WEB, COMMIT, own);
    const shelf = recipes(true, reads);

    assert.equal(shelf.find('lager', { repo: WEB, commit: COMMIT })?.firstStep, 'roaster');
    assert.equal(shelf.find('lager', { repo: WEB }), undefined);
    assert.equal(shelf.origin?.('lager', { repo: WEB, commit: COMMIT }), 'project');
  });

  it('says whether the repository counts as the setting does', () => {
    assert.equal(recipes(true).projectFiles?.(WEB), true);
    assert.equal(recipes(false).projectFiles?.(WEB), false);
  });

  it("throws doctor's line when the Brewery's own files are not valid", () => {
    writeFileSync(join(brewery.path, 'brewers', 'roaster.md'), 'not a brewer');

    assert.throws(() => recipes(true), /roaster/);
  });
});
