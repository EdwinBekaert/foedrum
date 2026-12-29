// A project's file of the sanitizer's name is held to give a cleaned text, as the engine reads it;
// any other brewer of the project is not.

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { loadProjects } from '../../src/engine/project-files.ts';
import type { LoadedRecipes } from '../../src/engine/recipe-files.ts';
import { brewerFile, recipeFile } from '../helpers/brewery-files.ts';
import { about, ownFiles, valid } from '../helpers/project-files.ts';
import { APP } from '../helpers/project-plans.ts';
import { FIRST, projectSetup, WEB } from '../helpers/project-serve.ts';
import { brewerStep } from '../helpers/recipe-steps.ts';

const house = {
  recipes: [recipeFile('pale', [brewerStep('only', 'brewmaster')])],
  brewers: [brewerFile('brewmaster')],
};

/** The load of APP whose own brewer `name` has `output`, with `sanitizer` the one the Brewery names. */
const loadWith = (
  name: string,
  output: { doc: string; schema: string },
  sanitizer?: string,
): LoadedRecipes => {
  const file = brewerFile(name, { output });
  return loadProjects(house, new Map([[APP, ownFiles({ brewers: [file] })]]), {
    unsandboxed: false,
    sanitizer,
  })({ repo: APP });
};

const CLEANED = { doc: 'sanitized.md', schema: 'sanitized' };
const REPORT = { doc: 'brew.md', schema: 'outDoc' };

describe("loadProjects: the sanitizer's file", () => {
  it('breaks the project when its file of the sanitizer gives another kind of out doc, naming the file', () => {
    const problems = about(
      loadWith('sanitizer', REPORT, 'sanitizer'),
      '.foedrum/brewers/sanitizer.md',
    );

    assert.match(problems, /output\.schema must be sanitized/);
  });

  it('loads a file of the sanitizer that gives a cleaned text', () => {
    valid(loadWith('sanitizer', CLEANED, 'sanitizer'));
  });

  it("holds only the brewer the Brewery names as its sanitizer, whatever the name of another's", () => {
    valid(loadWith('scrubber', REPORT, 'sanitizer'));
    assert.ok(!loadWith('scrubber', REPORT, 'scrubber').valid);
  });
});

describe("loadProjects: a running batch and the sanitizer's file", () => {
  const unfit = brewerFile('sanitizer', { output: REPORT });
  const load = (running: boolean): LoadedRecipes =>
    loadProjects(house, new Map([[APP, ownFiles({ brewers: [unfit] })]]), {
      unsandboxed: false,
      sanitizer: 'sanitizer',
      running,
    })({ repo: APP });

  it("goes on when the Brewery names a brewer the project's own file of which gives no cleaned text", () => {
    valid(load(true));
  });

  it('breaks the project for a new order with the same file', () => {
    assert.match(about(load(false), '.foedrum/brewers/sanitizer.md'), /output\.schema/);
  });
});

describe("serve's setup: the sanitizer the Brewery names", () => {
  it('holds the new orders of a repository whose own file of that sanitizer gives no cleaned text', () => {
    // Windows refuses a work root without its drive.
    const setup = projectSetup(resolve('made-up', 'work'));
    setup.projects?.set(
      WEB,
      FIRST,
      ownFiles({ brewers: [brewerFile('sanitizer', { output: REPORT })] }),
    );

    const held = setup.recipes.turnedOff?.('stout', { repo: WEB, commit: FIRST });

    assert.match(held ?? '', /\.foedrum\/brewers\/sanitizer\.md: the sanitizer's output\.schema/);
  });
});
