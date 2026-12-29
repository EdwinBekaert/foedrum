// The Brewery's recipe files as the engine's Recipes, the shell: reads `recipes/*.jsonc`,
// `brewers/*.md` and the lenses of `lenses/diff/` and `lenses/plan/` from the Brewery's root, and
// the same folders of Foedrum's own `defaults/` (docs/design/recipes/configuration.md).
// recipe-files.ts decides.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorCode, messageOf } from '../platform/errors.ts';
import { TurnedOff } from '../schemas/brewery-config.ts';
import { PathSafeId } from '../schemas/ids.ts';
import { readJsonc } from '../schemas/read.ts';
import { z } from '../schemas/zod.ts';
import { type ProjectShelfOptions, projectReads, projectShelf } from './project-shelf.ts';
import {
  type BreweryFile,
  type BreweryFiles,
  invalidRecipes,
  type LoadedRecipes,
  loadRecipes,
} from './recipe-files.ts';
import type { Recipes } from './recipes.ts';
import { rolesOf } from './roles.ts';

/**
 * Foedrum's own defaults: `defaults/` of the install this module is in, never of the working
 * directory, so a Brewery gets the defaults of the Foedrum that runs it.
 */
export const FOEDRUM_DEFAULTS = fileURLToPath(new URL('../../defaults', import.meta.url));

/**
 * The files ending in `extension` directly in `folder`, by name, as `<prefix>folder/<name>`.
 */
function readFolder(root: string, folder: string, extension: string, prefix = ''): BreweryFile[] {
  let names: string[];
  try {
    // A folder with the extension is listed too, so reading it fails the load.
    names = readdirSync(join(root, folder))
      .filter((name) => name.endsWith(extension))
      .sort();
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    return [{ path: `${prefix}${folder}`, unreadable: messageOf(error) }];
  }
  return names.map((name) => {
    const path = `${prefix}${folder}/${name}`;
    try {
      return { path, text: readFileSync(join(root, folder, name), 'utf8') };
    } catch (error) {
      return { path, unreadable: messageOf(error) };
    }
  });
}

/**
 * The lens files of `lenses/diff/` and `lenses/plan/`, and those directly in `lenses/`, which the
 * load refuses for their place. A `lenses/` that cannot be read is listed alone.
 */
function readLenses(root: string, prefix = ''): BreweryFile[] {
  const stray = readFolder(root, 'lenses', '.md', prefix);
  if (stray.some(({ path }) => path === `${prefix}lenses`)) return stray;
  return [
    ...stray,
    ...readFolder(root, 'lenses/diff', '.md', prefix),
    ...readFolder(root, 'lenses/plan', '.md', prefix),
  ];
}

/** The recipe, brewer and lens files directly in their folders of `root`, by name. */
const readKinds = (root: string, prefix?: string) => ({
  recipes: readFolder(root, 'recipes', '.jsonc', prefix),
  brewers: readFolder(root, 'brewers', '.md', prefix),
  lenses: readLenses(root, prefix),
});

/** Foedrum's `models.jsonc` in `defaults`, by its path in `defaults/`; none where it is missing. */
function readDefaultModels(defaults: string): { models?: BreweryFile } {
  const path = 'defaults/models.jsonc';
  try {
    return { models: { path, text: readFileSync(join(defaults, 'models.jsonc'), 'utf8') } };
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return {};
    return { models: { path, unreadable: messageOf(error) } };
  }
}

/**
 * The recipe, brewer and lens files in their folders, by name, and those of `defaults`
 * (Foedrum's own) by their path in `defaults/`, with its `models.jsonc`; a missing
 * folder or file has none. A file or folder that cannot be read is listed with the reason, so it
 * fails the load.
 */
export function readBreweryFiles(root: string, defaults = FOEDRUM_DEFAULTS): BreweryFiles {
  return {
    ...readKinds(root),
    defaults: { ...readKinds(defaults, 'defaults/'), ...readDefaultModels(defaults) },
  };
}

/**
 * Only `turnedOff` and `sanitizerBrewer` of foedrum.jsonc: its other keys are checked where they are
 * read.
 */
const SettingsInConfig = z.looseObject({
  turnedOff: TurnedOff.optional(),
  sanitizerBrewer: PathSafeId.optional(),
});

/**
 * What foedrum.jsonc in `root` turns off and names as the sanitizer, the defaults without the file;
 * throws when it cannot be read, so a file in error never turns a recipe back on.
 */
function readSettings(root: string): { turnedOff: TurnedOff | undefined; sanitizer: string } {
  // A missing file sets nothing.
  let text = '{}';
  try {
    text = readFileSync(join(root, 'foedrum.jsonc'), 'utf8');
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
  const read = readJsonc(text, SettingsInConfig);
  if (!read.valid) throw new Error(`foedrum.jsonc: ${read.reason.replaceAll('\n', ' ')}`);
  const { turnedOff } = read.value;
  return { turnedOff, sanitizer: rolesOf(read.value).sanitizerBrewer };
}

/**
 * The Brewery's files, what it turns off and their load; throws doctor's message when they are not
 * valid.
 */
function readLoaded(root: string) {
  const brewery = readBreweryFiles(root);
  const { turnedOff, sanitizer } = readSettings(root);
  const loaded = loadRecipes(brewery, turnedOff);
  if (!loaded.valid) throw new Error(invalidRecipes(loaded.problems));
  return { brewery, turnedOff, sanitizer, loaded };
}

/**
 * The Brewery's loaded files, which answer for a recipe that names its version too; throws doctor's
 * message when they are not valid.
 */
export function loadBrewery(root: string): Extract<LoadedRecipes, { valid: true }> {
  const { brewery, turnedOff, sanitizer, loaded } = readLoaded(root);
  // A reader of the Brewery alone counts no repository's files.
  const { recipes, brewers, checks } = projectShelf(loaded, {
    brewery,
    turnedOff,
    sanitizer,
    counts: () => false,
    reads: projectReads(),
    unsandboxed: false,
  });
  // Left out: with it a choice would record whether a repository's files count, which none do.
  const { projectFiles: _, ...asTheBrewery } = recipes;
  return {
    ...loaded,
    recipes: asTheBrewery,
    brewers: { ...loaded.brewers, ...brewers },
    checks,
  };
}

/** The Brewery's recipes; throws doctor's message when its files are not valid. */
export function breweryRecipes(root: string): Recipes {
  return loadBrewery(root).recipes;
}

/**
 * The Brewery's recipes over the files of its repositories that `options.reads` holds, as serve's
 * shelf gives them, with the sanitizer foedrum.jsonc names; throws doctor's message when the
 * Brewery's own files are not valid.
 */
export function projectRecipes(
  root: string,
  options: Pick<ProjectShelfOptions, 'counts' | 'reads' | 'unsandboxed'>,
): Recipes {
  const { brewery, turnedOff, sanitizer, loaded } = readLoaded(root);
  return projectShelf(loaded, { ...options, brewery, turnedOff, sanitizer }).recipes;
}

/**
 * What `read` gives for each folder directly in `folder` of `root`, by name. A missing folder has
 * none; one that cannot be listed is named by its own path.
 */
function inFolders(
  root: string,
  folder: string,
  read: (inner: string) => BreweryFile[],
): BreweryFile[] {
  let names: string[];
  try {
    names = readdirSync(join(root, folder), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    return [{ path: folder, unreadable: messageOf(error) }];
  }
  return names.flatMap((name) => read(`${folder}/${name}`));
}

/**
 * The Brewery's house-yeast rule files: the `.md` files directly in `house-yeast/`, and those in
 * `house-yeast/<owner>/<name>/` for the repositories whose rules the Brewery keeps, by their path
 * from the Brewery's root.
 */
export function readHouseYeast(root: string): BreweryFile[] {
  const direct = readFolder(root, 'house-yeast', '.md');
  // A house-yeast/ that cannot be listed is named once.
  if (direct.some(({ path }) => path === 'house-yeast')) return direct;
  return [
    ...direct,
    ...inFolders(root, 'house-yeast', (owner) =>
      inFolders(root, owner, (folder) => readFolder(root, folder, '.md')),
    ),
  ];
}

/**
 * The Brewery's test maps, `test-maps/<owner>/<name>.jsonc`, for the repositories whose map it
 * keeps, by their path from the Brewery's root.
 */
export function readTestMaps(root: string): BreweryFile[] {
  return inFolders(root, 'test-maps', (owner) => readFolder(root, owner, '.jsonc'));
}
