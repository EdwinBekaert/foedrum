// A repository's own recipes, brewers and lenses over the Brewery's and Foedrum's defaults
// (docs/design/recipes/recipes.md).

import { createHash } from 'node:crypto';
import type { TurnedOff } from '../schemas/brewery-config.ts';
import { type BrokenFile, MAX_FILE_PROBLEM, MOST_BROKEN_FILES } from '../schemas/events.ts';
import { readJsonc } from '../schemas/read.ts';
import { Recipe, type Step, stepId, walk } from '../schemas/recipe.ts';
import { RECIPE_CHOICE } from '../schemas/recipe-choice.ts';
import { SANITIZED } from '../schemas/sanitized.ts';
import { withoutSecrets } from './out-doc-text.ts';
import { LONGEST_RULE, namesOutside } from './outside-paths.ts';
import {
  type BreweryFile,
  type BreweryFiles,
  type FilesByKind,
  filesInUse,
  isOwnCheck,
  keyOf,
  type LoadedRecipes,
  loadRecipes,
  nameOf,
  type StepBrewers,
} from './recipe-files.ts';
import { type Asked, recipeVersion } from './recipes.ts';
import { type StepAgents, stepAgentProblems } from './step-agents.ts';

/** A repository's own files, each by its path in the repository, under `.foedrum/`. */
export type ProjectFiles = Required<FilesByKind>;

export interface ProjectSettings {
  /** What the Brewery's foedrum.jsonc turns off. */
  turnedOff?: TurnedOff | undefined;
  /** Whether check steps run with no OS sandbox here. */
  unsandboxed: boolean;
  /**
   * The load is of a batch that runs already: what the Brewery turned off, or named as its
   * sanitizer, since it began does not break the project's files for it, as it does for a new order.
   */
  running?: boolean;
  /** The name of the brewer that cleans claimed issues: a project's file of it must give a cleaned text. */
  sanitizer?: string | undefined;
  /** The agents of models.jsonc: a step of a project's recipe that names one must fit it. */
  stepAgents?: StepAgents | undefined;
}

/** The Brewery's files with each file of a repository's own in place of the one of its name. */
const over = (own: ProjectFiles, brewery: BreweryFiles): BreweryFiles => ({
  ...brewery,
  ...filesInUse({ ...own, defaults: brewery }),
});

/**
 * Why a project's recipe may not have `step`: whoever merges into one repository writes it, so it
 * reaches no further than a pull request for an order of that repository. It may name any agent of
 * models.jsonc for a step, and with it that agent's login.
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
  if (isOwnCheck(step)) {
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

type Loaded = Extract<LoadedRecipes, { valid: true }>;

/** The lenses a recipe's step reads: its step's and those its brewer's inputs name. */
const lensesRead = ({ brewers }: Loaded, recipe: string, id: string): string[] => [
  ...new Map(brewers.find(recipe, id)?.lenses).keys(),
];

/** What the step `id` of `recipe` needs that is turned off, as `brewer <name>` or `lens <name>`. */
const stepNeedsOff = (
  loaded: Loaded,
  recipe: string,
  id: string,
  brewer: string,
  { brewers = [], lenses = [] }: TurnedOff,
): string[] => [
  ...(brewers.includes(brewer) ? [`brewer ${brewer}`] : []),
  ...lensesRead(loaded, recipe, id)
    .filter((lens) => lenses.includes(lens))
    .map((lens) => `lens ${lens}`),
];

const needsOffLine = (recipe: string, id: string, need: string): string =>
  `the recipe ${recipe} at step "${id}" needs the ${need}, which the Brewery turned off in foedrum.jsonc`;

/**
 * One line for each brewer or lens turned off that the version `recipe` names needs: a setup checks
 * the needs of the closest versions alone.
 */
export const versionNeedsOff = (
  loaded: Loaded,
  recipe: string,
  turnedOff: TurnedOff = {},
): string[] => {
  const { name } = recipeVersion(recipe);
  return loaded.catalog.stepLevels.flatMap(({ path, stepId: id, brewer }) =>
    nameOf(path) === name
      ? stepNeedsOff(loaded, name, id, brewer, turnedOff).map((need) =>
          needsOffLine(recipe, id, need),
        )
      : [],
  );
};

/**
 * One line for each brewer or lens turned off that a repository's own recipe or brewer brings into
 * a recipe in use. The Brewery's own needs are `turnedOffProblems`'.
 */
function turnedOffNeeds(loaded: Loaded, own: ProjectFiles, turnedOff: TurnedOff): string[] {
  const ownRecipes = new Set(own.recipes.map(({ path }) => path));
  const ownBrewers = new Map(own.brewers.map(({ path }) => [nameOf(path), path]));
  return loaded.catalog.stepLevels.flatMap(({ path, stepId: id, brewer }) => {
    const recipe = nameOf(path);
    const file = ownRecipes.has(path) ? path : ownBrewers.get(brewer);
    if (file === undefined || turnedOff.recipes?.includes(recipe)) return [];
    return stepNeedsOff(loaded, recipe, id, brewer, turnedOff).map(
      (need) => `${file}: ${needsOffLine(recipe, id, need)}`,
    );
  });
}

/**
 * One line for each rule of a project's brewer that names a path outside its worktree, or is too
 * long to be read for one.
 */
const outsideRules = ({ catalog }: Loaded, ownPaths: ReadonlySet<string>): string[] =>
  catalog.brewers.flatMap(({ path, brewer }) =>
    ownPaths.has(path)
      ? brewer.tools.allow.flatMap((rule) => {
          if (rule.length > LONGEST_RULE) {
            return [
              `${path}: an allow rule of ${rule.length} characters is longer than the ${LONGEST_RULE} a rule of a project's brewer may be`,
            ];
          }
          return namesOutside(rule)
            ? [
                `${path}: the rule "${rule}" names a path outside the worktree, which no rule of a project's brewer may`,
              ]
            : [];
        })
      : [],
  );

/** One line when the project's file of the sanitizer's name does not give a cleaned text. */
const unfitSanitizer = (
  { catalog }: Loaded,
  ownPaths: ReadonlySet<string>,
  sanitizer: string | undefined,
): string[] =>
  catalog.brewers.flatMap(({ path, name, brewer }) =>
    ownPaths.has(path) && name === sanitizer && brewer.output.schema !== SANITIZED
      ? [
          `${path}: the sanitizer's output.schema must be ${SANITIZED}, as the engine reads its text`,
        ]
      : [],
  );

/** What keeps the agents the steps of a project's recipes name from running them. */
const unfitAgents = (
  { catalog }: Loaded,
  ownPaths: ReadonlySet<string>,
  stepAgents: StepAgents | undefined,
): string[] =>
  stepAgents === undefined
    ? []
    : catalog.stepLevels
        .filter(({ path, agent }) => ownPaths.has(path) && agent !== undefined)
        .flatMap((step) => stepAgentProblems(step, stepAgents));

/** The recipes whose batches are held: a project's own, and those naming a brewer or lens of one. */
const heldRecipes = (loaded: Loaded, ownPaths: ReadonlySet<string>): ReadonlySet<string> => {
  const owned = (files: readonly { name: string; path: string }[]) =>
    new Set(files.filter(({ path }) => ownPaths.has(path)).map(({ name }) => name));
  const ownBrewers = owned(loaded.catalog.brewers);
  const ownLenses = owned(loaded.catalog.lenses);
  return new Set(
    loaded.catalog.stepLevels.flatMap(({ path, stepId: id, brewer }) => {
      const recipe = nameOf(path);
      return ownPaths.has(path) ||
        ownBrewers.has(brewer) ||
        lensesRead(loaded, recipe, id).some((lens) => ownLenses.has(lens))
        ? [recipe]
        : [];
    }),
  );
};

/** `loaded` with the brewer of each step marked when its batch is held to `repo`. */
const holding = (loaded: Loaded, ownPaths: ReadonlySet<string>, repo: string): Loaded => {
  const recipes = heldRecipes(loaded, ownPaths);
  const find: StepBrewers['find'] = (recipe, id, asked) => {
    const found = loaded.brewers.find(recipe, id, asked);
    // The step that chooses the recipe reads what every recipe of the repository's own says.
    const held =
      recipes.has(recipe) || (ownPaths.size > 0 && found?.brewer.output.schema === RECIPE_CHOICE);
    return found !== undefined && held ? { ...found, held: repo } : found;
  };
  return { ...loaded, brewers: { ...loaded.brewers, find } };
};

/** The load for the orders of `repo`: invalid when its own files make it so. */
export function loadProject(
  brewery: BreweryFiles,
  repo: string,
  own: ProjectFiles,
  { turnedOff = {}, unsandboxed, running, sanitizer, stepAgents }: ProjectSettings,
): LoadedRecipes {
  const loaded = loadRecipes(over(own, brewery), turnedOff);
  const refused = refusedSteps(own.recipes, unsandboxed);
  if (!loaded.valid) return { valid: false, problems: [...loaded.problems, ...refused] };
  const ownPaths = new Set(Object.values(own).flatMap((files) => files.map(({ path }) => path)));
  const problems = [
    ...(running
      ? []
      : [
          ...turnedOffNeeds(loaded, own, turnedOff),
          ...unfitSanitizer(loaded, ownPaths, sanitizer),
          // The Brewery's models.jsonc may drop an agent under a batch that runs already, whose
          // plan then fails its attempt with the reason.
          ...unfitAgents(loaded, ownPaths, stepAgents),
        ]),
    ...outsideRules(loaded, ownPaths),
    ...refused,
  ];
  return problems.length > 0 ? { valid: false, problems } : holding(loaded, ownPaths, repo);
}

/** What is broken in a repository's own files, and what an answer to it holds for. */
export interface BrokenProject {
  /** Of every file of the repository's own, so a change of any of them asks again. */
  digest: string;
  /** Each broken file, with the version there is in its place. */
  files: BrokenFile[];
  /** What is wrong that names no file of the repository. */
  rest?: string[];
  /** How many more broken files or problems there are than these. */
  more: number;
}

const digestOf = (own: ProjectFiles): string => {
  const files = Object.values(own)
    .flat()
    .map((file) => [file.path, 'text' in file ? file.text : { unreadable: file.unreadable }])
    .sort(([one], [other]) => (String(one) < String(other) ? -1 : 1));
  return createHash('sha256').update(JSON.stringify(files)).digest('hex');
};

/** `own` without the files at `paths`, so the Brewery's or the default of each is taken. */
export const withoutFiles = (own: ProjectFiles, paths: ReadonlySet<string>): ProjectFiles => {
  const kept = (files: readonly BreweryFile[]) => files.filter(({ path }) => !paths.has(path));
  return { recipes: kept(own.recipes), brewers: kept(own.brewers), lenses: kept(own.lenses) };
};

/** The version there is of the file a repository has at `path`: the Brewery's, else a default. */
function otherVersion(brewery: BreweryFiles, path: string): BrokenFile['instead'] {
  const [, kind] = path.split('/') as [string, keyof ProjectFiles];
  const named = (files: readonly BreweryFile[] = []) =>
    files.some((file) => keyOf(file.path) === keyOf(path));
  if (named(brewery[kind])) return 'brewery';
  return named(brewery.defaults?.[kind]) ? 'default' : undefined;
}

// A problem can quote the file, so none is kept that looks like a secret.
const shownProblem = (text: string): string =>
  withoutSecrets(text, '', () => false).slice(0, MAX_FILE_PROBLEM);

/**
 * What keeps the files of `repo` from loading for a new order; undefined when they load. A broken
 * file can hide another behind it, so each one with another version is left out and the rest loaded
 * again, until no further file is named.
 */
export function brokenProject(
  brewery: BreweryFiles,
  repo: string,
  own: ProjectFiles,
  settings: ProjectSettings,
): BrokenProject | undefined {
  const load = (files: ProjectFiles) => loadProject(brewery, repo, files, settings);
  let loaded = load(own);
  if (loaded.valid) return undefined;
  const paths = Object.values(own).flatMap((files) => files.map(({ path }) => path));
  const named = new Map<string, BrokenFile>();
  const left = new Set<string>();
  let rest: string[] = [];
  let found = true;
  while (!loaded.valid && found) {
    const lines = new Map<string, string[]>();
    rest = [];
    for (const line of loaded.problems) {
      const path = paths.find((each) => line.startsWith(`${each}: `));
      if (path === undefined) rest.push(shownProblem(line));
      else lines.set(path, [...(lines.get(path) ?? []), line.slice(path.length + 2)]);
    }
    found = false;
    for (const [path, problems] of lines) {
      if (named.has(path)) continue;
      const instead = otherVersion(brewery, path);
      const problem = shownProblem(problems.join('; '));
      named.set(path, { path, problem, ...(instead === undefined ? {} : { instead }) });
      if (instead === undefined) continue;
      left.add(path);
      found = true;
    }
    if (found) loaded = load(withoutFiles(own, left));
  }
  if (loaded.valid) rest = [];
  const files = [...named.values()];
  return {
    digest: digestOf(own),
    files: files.slice(0, MOST_BROKEN_FILES),
    ...(rest.length === 0 ? {} : { rest: rest.slice(0, MOST_BROKEN_FILES) }),
    more:
      Math.max(0, files.length - MOST_BROKEN_FILES) + Math.max(0, rest.length - MOST_BROKEN_FILES),
  };
}

/** The load that answers what is asked, from each repository's files by `owner/name`. */
export function loadProjects(
  brewery: BreweryFiles,
  projects: ReadonlyMap<string, ProjectFiles>,
  settings: ProjectSettings,
): (asked: Asked) => LoadedRecipes {
  const house = loadRecipes(brewery, settings.turnedOff);
  const loads = new Map<string | undefined, LoadedRecipes>(
    [...projects].map(([repo, own]) => [repo, loadProject(brewery, repo, own, settings)]),
  );
  return ({ repo }) => loads.get(repo) ?? house;
}
