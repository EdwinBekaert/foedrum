// A project's own files (`.foedrum/` in its repository) for the tests of `loadProjects`, and how a
// load of them ended.

import assert from 'node:assert/strict';
import type { ProjectFiles } from '../../src/engine/project-files.ts';
import type { BreweryFile, LoadedRecipes } from '../../src/engine/recipe-files.ts';

const inProject = (file: BreweryFile): BreweryFile => ({ ...file, path: `.foedrum/${file.path}` });

export const project = (files: Partial<ProjectFiles> = {}): ProjectFiles => ({
  recipes: [],
  brewers: [],
  lenses: [],
  ...files,
});

/** A project's files, as its folder holds them: each under `.foedrum/`. */
export const ownFiles = (files: Partial<ProjectFiles>): ProjectFiles =>
  project({
    recipes: (files.recipes ?? []).map(inProject),
    brewers: (files.brewers ?? []).map(inProject),
    lenses: (files.lenses ?? []).map(inProject),
  });

/** The load, which must have nothing wrong. */
export const valid = (loaded: LoadedRecipes): Extract<LoadedRecipes, { valid: true }> => {
  assert.ok(loaded.valid, loaded.valid ? '' : loaded.problems.join('\n'));
  return loaded;
};

/** What the problem lines of `file` say after its path; fails when there is none. */
export const about = (loaded: LoadedRecipes, file: string): string => {
  assert.ok(!loaded.valid, 'the project should not load');
  const lines = loaded.problems.filter((line) => line.startsWith(`${file}: `));
  assert.ok(lines.length > 0, `no problem of ${file} in: ${loaded.problems.join('\n')}`);
  return lines.map((line) => line.slice(file.length + 2)).join('\n');
};
