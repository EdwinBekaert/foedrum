// A repository's own recipes, brewers and lenses over the Brewery's and Foedrum's defaults
// (docs/design/recipes/recipes.md). Nothing calls it yet.

import type { TurnedOff } from '../schemas/brewery-config.ts';
import { readJsonc } from '../schemas/read.ts';
import { MEASURE_TEXT, Recipe, type Step, SYSTEM_RUN, stepId, walk } from '../schemas/recipe.ts';
import {
  type BreweryFile,
  type BreweryFiles,
  keptDefaults,
  type LoadedRecipes,
  loadRecipes,
  nameOf,
} from './recipe-files.ts';
import type { Asked } from './recipes.ts';

/** A repository's own files, each by its path in the repository, under `.foedrum/`. */
export interface ProjectFiles {
  recipes: readonly BreweryFile[];
  brewers: readonly BreweryFile[];
  lenses: readonly BreweryFile[];
}

export interface ProjectSettings {
  /** What the Brewery's foedrum.jsonc turns off. */
  turnedOff?: TurnedOff;
  /** Whether check steps run with no OS sandbox here. */
  unsandboxed: boolean;
}

/** The Brewery's files with each file of a repository's own in place of the one of its name. */
const over = (own: ProjectFiles, brewery: BreweryFiles): BreweryFiles => ({
  ...brewery,
  recipes: [...own.recipes, ...keptDefaults(own.recipes, brewery.recipes)],
  brewers: [...own.brewers, ...keptDefaults(own.brewers, brewery.brewers)],
  lenses: [...own.lenses, ...keptDefaults(own.lenses, brewery.lenses)],
});

/**
 * Why a project's recipe may not have `step`: whoever merges into one repository writes it, so it
 * reaches no further than a pull request for an order of that repository.
 */
function reachesPast(step: Step, unsandboxed: boolean): string | undefined {
  if ('action' in step) {
    return step.action === 'openPullRequest'
      ? undefined
      : `has the action "${step.action}": the one action of a project's recipe is openPullRequest`;
  }
  if ('prove' in step) return 'is a prove step: a proof runs in the repository of another order';
  if ('brewer' in step && step.interactive === true) {
    return "is interactive: a project's recipe opens no session on the engineer's terminal";
  }
  if (!('check' in step)) return undefined;
  if (step.check === SYSTEM_RUN || step.check === MEASURE_TEXT) {
    return `has the check ${step.check}, which Foedrum runs on its own, outside the repository's checks: a project's recipe may not use it`;
  }
  return unsandboxed && [step.check].flat().some((check) => typeof check !== 'string')
    ? 'has a literal command, and checks here run outside the sandbox: name a check instead'
    : undefined;
}

/** One line for each step of a project's recipes that reaches past its order. */
const refusedSteps = (recipes: readonly BreweryFile[], unsandboxed: boolean): string[] =>
  recipes.flatMap((file) => {
    const read = 'text' in file ? readJsonc(file.text, Recipe) : undefined;
    // A file that does not read is the load's to report.
    if (read?.valid !== true) return [];
    return [...walk(read.value.steps, ['steps'])].flatMap(({ step }) => {
      const why = reachesPast(step, unsandboxed);
      return why === undefined ? [] : [`${file.path}: step "${stepId(step)}" ${why}`];
    });
  });

/**
 * One line for each brewer or lens turned off that a repository's own recipe or brewer brings into
 * a recipe in use. The Brewery's own needs are `turnedOffProblems`'.
 */
function turnedOffNeeds(
  loaded: Extract<LoadedRecipes, { valid: true }>,
  own: ProjectFiles,
  { recipes = [], brewers = [], lenses = [] }: TurnedOff,
): string[] {
  const ownRecipes = new Set(own.recipes.map(({ path }) => path));
  const ownBrewers = new Map(own.brewers.map(({ path }) => [nameOf(path), path]));
  return loaded.catalog.stepLevels.flatMap(({ path, stepId: id, brewer }) => {
    const recipe = nameOf(path);
    const file = ownRecipes.has(path) ? path : ownBrewers.get(brewer);
    if (file === undefined || recipes.includes(recipe)) return [];
    // Its step's lenses and those its inputs name.
    const read = [...new Map(loaded.brewers.find(recipe, id)?.lenses).keys()];
    const needs = [
      ...(brewers.includes(brewer) ? [`brewer ${brewer}`] : []),
      ...read.filter((lens) => lenses.includes(lens)).map((lens) => `lens ${lens}`),
    ];
    return needs.map(
      (need) =>
        `${file}: the recipe ${recipe} at step "${id}" needs the ${need}, which the Brewery turned off in foedrum.jsonc`,
    );
  });
}

/** The load for one repository's orders: invalid when its own files make it so. */
function loadProject(
  brewery: BreweryFiles,
  own: ProjectFiles,
  { turnedOff = {}, unsandboxed }: ProjectSettings,
): LoadedRecipes {
  const loaded = loadRecipes(over(own, brewery), turnedOff);
  const problems = [
    ...(loaded.valid ? turnedOffNeeds(loaded, own, turnedOff) : loaded.problems),
    ...refusedSteps(own.recipes, unsandboxed),
  ];
  return problems.length > 0 ? { valid: false, problems } : loaded;
}

/** The load that answers what is asked, from each repository's files by `owner/name`. */
export function loadProjects(
  brewery: BreweryFiles,
  projects: ReadonlyMap<string, ProjectFiles>,
  settings: ProjectSettings,
): (asked: Asked) => LoadedRecipes {
  const house = loadRecipes(brewery, settings.turnedOff);
  const loads = new Map<string | undefined, LoadedRecipes>(
    [...projects].map(([repo, own]) => [repo, loadProject(brewery, own, settings)]),
  );
  return ({ repo }) => loads.get(repo) ?? house;
}
