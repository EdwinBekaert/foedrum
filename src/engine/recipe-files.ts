// The Brewery's recipe files as the engine's Recipes (docs/design/recipes/recipes.md), the core:
// every recipe, brewer and lens file is read and checked, and either all of them load or none
// does. Foedrum's defaults lie under the Brewery's files: a Brewery file replaces the default of
// its name, a lens the default of its folder and name. brewery-files.ts reads the files.

import { fileName } from '../formats/manifest-reader.ts';
import { BrewerFrontmatter } from '../schemas/brewer.ts';
import type { TurnedOff } from '../schemas/brewery-config.ts';
import { INFECTION_VERDICT } from '../schemas/infection-verdict.ts';
import { LEARNING_LIST } from '../schemas/learning-list.ts';
import type { Effort, ModelLevel } from '../schemas/models.ts';
import {
  AUDIT,
  FINING,
  GAUGE,
  LAB_TECH,
  MUTANTS,
  NIP,
  POLISHING,
  PULL_REQUEST,
  REFUTATION,
  STOCKTAKING,
  SURVEY,
  TASTING,
  THREAT_MODEL,
} from '../schemas/out-doc.ts';
import { PILOT_FINDINGS } from '../schemas/pilot-findings.ts';
import { ORDER_SCHEMAS, PILOT_PANEL } from '../schemas/pilot-panel.ts';
import { PILOT_SCOPE } from '../schemas/pilot-scope.ts';
import { PLAN, STOCKTAKE_PLAN } from '../schemas/plan.ts';
import { durationMs } from '../schemas/primitives.ts';
import { readDoc, readJsonc } from '../schemas/read.ts';
import {
  type CheckRef,
  type ChosenBy,
  MEASURE_TEXT,
  MOST_DONE_WHEN_CHECKS,
  Recipe as RecipeFile,
  type RecipeGuidance,
  type RecipeType,
  readExpression,
  type Step,
  SYSTEM_RUN,
  stepBrewerName,
  stepId,
  stepKind,
  walk,
} from '../schemas/recipe.ts';
import { RECIPE_CHOICE } from '../schemas/recipe-choice.ts';
import { SANITIZED } from '../schemas/sanitized.ts';
import { SCOUTING } from '../schemas/scouting.ts';
import type { StepOutcome } from '../schemas/step-outcome.ts';
import {
  type Attempt,
  type Batch,
  onFindings,
  placeOnPath,
  roundRouteOf,
  roundStartOf,
} from './fold.ts';
import { MASH_IN } from './mash-in.ts';
import {
  type Asked,
  cleansUp,
  learns,
  ONLY_WHEN_SENT,
  type Recipe,
  type RecipeAction,
  type RecipeDuties,
  type Recipes,
  type RouteWhy,
  ranPastTestFirst,
  reviewsPlan,
  STOCKTAKING_GROUP,
  type Stall,
} from './recipes.ts';
import { resolveRecipe } from './resolve-recipe.ts';
import { type RoleSettings, type Roles, rolesOf } from './roles.ts';
import { originOf, type ReadFile, type StepRead } from './step-files.ts';
import { REFUTE_STEP } from './stocktake-record.ts';
import { storedFieldsOf } from './succeeded-attempt.ts';
import { turnedOffProblems, turnedOffReason } from './turned-off.ts';

/** A file of the Brewery, by its path from the Brewery's root with `/`: its text, or why not. */
export type BreweryFile = { path: string } & ({ text: string } | { unreadable: string });

/** The files of one kind: recipes (`*.jsonc`), brewers and lenses (`*.md`). */
export interface FilesByKind {
  recipes: readonly BreweryFile[];
  brewers: readonly BreweryFile[];
  lenses?: readonly BreweryFile[];
}

/**
 * The Brewery's recipe files (`recipes/*.jsonc`), brewer files (`brewers/*.md`) and lens files
 * (`lenses/diff/*.md`, `lenses/plan/*.md`), and Foedrum's own defaults, each by its path in
 * `defaults/`.
 */
export interface BreweryFiles extends FilesByKind {
  defaults?: Partial<FilesByKind> & {
    /** Foedrum's `defaults/models.jsonc`, merged under the Brewery's models.jsonc. */
    models?: BreweryFile;
  };
}

/** A recipe a step that chooses the recipe may offer: its name, type, description and guidance. */
export interface RecipeChoice {
  name: string;
  type: RecipeType;
  description: string;
  guidance: RecipeGuidance;
}

/** Where a recipe's file and those of its brewers and lenses come from, each as `<origin>/<name>`. */
export interface RecipeSources {
  recipe: string;
  brewers: readonly string[];
  lenses: readonly string[];
}

/** The sources of each recipe offered, by its name. */
export type OfferedSources = ReadonlyMap<string, RecipeSources>;

/** The recipes a repository's orders can be built by, or why its files give none. */
export type RecipeList =
  { choices: readonly RecipeChoice[]; sources?: OfferedSources | undefined } | { broken: string };

/** Whose file the path of a loaded file names it, written beside its name. */
const sourced = (path: string, name: string): string => `${originOf(path)}/${name}`;

/** A lens's text, from the Brewery's `lenses/` or Foedrum's defaults. */
export interface Lens {
  /** Its folder and file name: `diff/<name>` or `plan/<name>`. */
  name: string;
  /** The file it was read from: `lenses/<folder>/<name>.md` or `defaults/lenses/<folder>/<name>.md`. */
  path: string;
  text: string;
}

/** A brewer as its step runs it: with the model level and effort the step names. */
export type BrewerOnStep = BrewerFrontmatter & { model: ModelLevel; effort: Effort };

/** A brewer file as read, before a step names its level and effort. */
export type ShelvedBrewer = Omit<StepBrewer, 'brewer'> & { brewer: BrewerFrontmatter };

/** The brewer of a recipe's step, with its instructions: the brewer file's body. */
export interface StepBrewer {
  /** Its brewer, with the model level and effort its step names. */
  brewer: BrewerOnStep;
  /** The agent of models.jsonc its step names; without one it runs on foedrum.jsonc's. */
  agent?: string;
  instructions: string;
  /** The lenses its inputs name, by name. */
  lenses?: ReadonlyMap<string, Lens>;
  /** On a Taster's or Stocktaker's step: the lens it reads through, `diff/<name>` or `plan/<name>`. */
  lens?: string;
  /** On a step that writes a plan: the plan lenses its recipe reviews it through, in the recipe's order. */
  planLenses?: readonly Lens[];
  /** On a Taster's step of several lenses: each, in the step's order, reviewed together. */
  together?: readonly string[];
  /** On a Stocktaker's step that names its attack classes: those it hunts. */
  classes?: readonly string[];
  /**
   * On a Watchman's step: the field each Stocktaker step that reads it names, with the lens that
   * step reads through and the classes it hunts, when it names them. The Watchman's out doc says
   * yes or no for each field.
   */
  hunters?: readonly { field: string; lens: string; classes?: readonly string[] }[];
  /** Its recipe's `children`: the steps of a parallel group, which a group input reads. */
  childrenOf?: Recipe['children'];
  /**
   * On a Taster's step: whether a `changes` verdict holds the batch up; on Brett's, whether a
   * survivor does.
   */
  blocking?: boolean;
  /** On a Taster's step in a parallel group of Tasters, whose findings go back together: the group. */
  group?: string;
  /** On an interactive step: the recipe's first message to the session. */
  interactive?: { prompt: string };
  /** On a step a person's choice schedules: that choice. */
  chosenBy?: ChosenBy;
  /**
   * On a step no later than the recipe's docs step: the steps after the docs step. The findings about
   * docs of a round one of them sends to this step are left to the docs step, which runs before that
   * step reads again.
   */
  docsTakes?: readonly string[];
  /**
   * On a step that chooses the recipe or accepts proposals: the Brewery's recipes but those with
   * such a step, in order; on a step whose brewer names the recipes input or writes a plan, or that
   * reviews a plan, those of type `brew`, the recipes a sub-order may run with.
   */
  choices?: readonly RecipeChoice[];
  /** Beside `choices`: where each of the recipes offered comes from. */
  sources?: OfferedSources;
  /**
   * On a step that chooses the recipe: the names of those `choices` whose recipe has a verdict
   * step, which its question always offers.
   */
  verdicts?: readonly string[];
  /** On a step whose brewer writes a plan: the most checks a sub-order's `doneWhen` lists, when it sets it. */
  doneWhenChecks?: number;
  /** On a step that chooses the recipe: the most outside questions it takes, when it sets it. */
  outsideQuestions?: number;
  /** Its recipe's cap on the house-yeast rules of every file, in tokens, when it sets one. */
  houseYeastTokens?: number;
  /**
   * Set by a project's load when the step's batch is held: the one repository its inputs and plans
   * hold text of (docs/design/recipes/brewers.md).
   */
  held?: string;
}

/** Whether the lenses of `found` review a plan, not a diff. */
export const reviewsAPlan = ({ together, lens }: Pick<StepBrewer, 'together' | 'lens'>): boolean =>
  (together?.[0] ?? lens)?.startsWith('plan/') === true;

/** What a step's `chooses` needs of its brewer: the out doc schema it answers with. */
const CHOOSES = {
  recipe: RECIPE_CHOICE,
  proposals: LEARNING_LIST,
  verdict: INFECTION_VERDICT,
} as const;

/** Why a recipe offered as a choice without guidance is refused, and the fix. */
const unguidedLine = (name: string): string =>
  `the recipe ${name} is offered as a choice, so it needs "guidance": add "guidance": { "chooseWhen": "<the orders it is for>", "notWhen": "<the orders it is not for, and what to choose for them>", "bestUsed": "<how it is best used>" }, each one line of at most 300 characters`;

/** Every brewer and lens in use, and what names them: what doctor reports on. */
export interface Catalog {
  brewers: readonly (ShelvedBrewer & { name: string; path: string })[];
  lenses: readonly Lens[];
  /**
   * The brewers the recipes' steps name, the lenses those brewers' inputs and steps name, and of
   * those the lenses a lens step reviews through.
   */
  named: {
    brewers: ReadonlySet<string>;
    lenses: ReadonlySet<string>;
    reviewLenses: ReadonlySet<string>;
  };
  /** Every brewer step's model level and effort, with its brewer and recipe file. */
  stepLevels: readonly StepLevels[];
}

/** A brewer step's model level and effort, which models.jsonc must translate for its agent. */
export interface StepLevels {
  path: string;
  stepId: string;
  brewer: string;
  model: ModelLevel;
  effort: Effort;
  /** The agent the step names, if it names one. */
  agent?: string;
}

/** The brewers of the loaded recipes' steps. */
export interface StepBrewers {
  /** The brewer of step `stepId` of recipe `recipe`, or `undefined` when there is no such step. */
  find(recipe: string, stepId: string, asked?: Asked): StepBrewer | undefined;
  /** Whether recipe `recipe` has a step of id `stepId`, of a brewer or not. */
  has(recipe: string, stepId: string, asked?: Asked): boolean;
  /**
   * The lens called `name`, `diff/<name>` or `plan/<name>`, or `undefined` when there is none.
   * Optional: without it a brewer's lens texts are those of its `StepBrewer.lenses`.
   */
  lens?(name: string, asked?: Asked): Lens | undefined;
  /** The recipes a plan's sub-orders may be built by, as `asked` asks; absent where none are told. */
  building?(asked?: Asked): RecipeList;
}

/** The checks of the loaded recipes' check steps. */
export interface StepChecks {
  /** The checks of step `stepId` of recipe `recipe`, or `undefined` when it is no check step. */
  find(recipe: string, stepId: string, asked?: Asked): readonly CheckRef[] | undefined;
  /** Whether any recipe has a check step. */
  any(): boolean;
  /** The step whose tests step `stepId` of recipe `recipe` proves red, when it is a red proof. */
  proves(recipe: string, stepId: string, asked?: Asked): string | undefined;
  /** The first red proof of recipe `recipe` and the step it proves, when it has one. */
  redProof(recipe: string, asked?: Asked): { id: string; of: string } | undefined;
  /**
   * The survey whose map step `stepId` of recipe `recipe` reads against one run, with the rounds
   * its onFail route sends back to it, when it is a survey's check.
   */
  surveys?(
    recipe: string,
    stepId: string,
    asked?: Asked,
  ): { of: string; maxRounds: number } | undefined;
  /** The check of recipe `recipe` that reads a survey's map, when it has one. */
  surveyCheck?(recipe: string, asked?: Asked): { id: string; of: string } | undefined;
  /** Whether step `stepId` of recipe `recipe` measures the batch's change to text. */
  measures?(recipe: string, stepId: string, asked?: Asked): boolean;
  /** Whether step `stepId` of recipe `recipe` runs the system of a proven Dependabot bump. */
  runsSystem?(recipe: string, stepId: string, asked?: Asked): boolean;
}

/**
 * A check step's checks, and for a red proof the step whose tests it proves; for a survey's check,
 * the survey and the rounds its route sends back to it.
 */
interface StepCheck {
  checks: readonly CheckRef[];
  of?: string;
  surveys?: { of: string; maxRounds: number };
  /** The step measures the batch's change to text a model reads, and runs no command. */
  measures?: true;
  /** The step runs the system of a claimed pull request, as its repository's `systemRun` says. */
  runsSystem?: true;
}

export type LoadedRecipes =
  | {
      valid: true;
      recipes: Recipes;
      /** The name of every recipe, turned off or not. */
      recipeNames: readonly string[];
      brewers: StepBrewers;
      checks: StepChecks;
      /** The paths of the default files in use: those the Brewery has no file of its name for. */
      defaults: readonly string[];
      catalog: Catalog;
      /** The recipes that prove their tests red, by name: `foedrum doctor` reads their test lines. */
      testFirst: readonly string[];
      /** The recipes not turned off that need a schedules entry. */
      duties: RecipeDuties;
      /** One line for each name turned off that cannot be, as `turnedOffProblems` words it. */
      turnedOffProblems: readonly string[];
    }
  /** One line per problem, each starting with the file it is about. */
  | { valid: false; problems: readonly string[] };

/** What doctor and a refused command say when the files are not valid. */
export const INVALID_RECIPES = "the Brewery's recipes are not valid";

/**
 * The most text one input of a brewer may hold: it reaches the prompt on stdin, and the event log
 * through the out doc. A lens is held to it when the brewer loads.
 */
export const MAX_INPUT_BYTES = 1024 * 1024;

/** The longest deadline a step may have: a year. */
const MAX_DEADLINE_MS = durationMs('365d');

/** A schema's reason in one line, as doctor prints it. */
const oneLine = (reason: string): string =>
  reason
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' ');

/** The name a file must hold: its file name without the extension. */
export const nameOf = (path: string): string => fileName(path).replace(/\.[^.]*$/, '');

/**
 * What a file replaces a default by: its path in its kind's folder, without the extension, so
 * `pint` for `recipes/pint.jsonc` and `diff/security` for `lenses/diff/security.md`.
 */
export const keyOf = (path: string): string =>
  path
    .replace(/^(?:defaults|\.foedrum)\//, '')
    .split('/')
    .slice(1)
    .join('/')
    .replace(/\.[^./]*$/, '');

/**
 * Whether `file` is a folder the shell could not list: its path names the folder, without a file
 * name and its extension, so it is never matched by name like a file.
 */
const isFolder = ({ path }: BreweryFile): boolean => !/\.[^/]*$/.test(path);

/**
 * The defaults of one kind that no file of `own` is named like: a Brewery file replaces them, as a
 * repository's own file replaces the Brewery's. A folder that could not be read is always kept, so
 * it fails the load.
 */
function keptDefaults(
  own: readonly BreweryFile[],
  defaults: readonly BreweryFile[] = [],
): readonly BreweryFile[] {
  const names = new Set(own.filter((file) => !isFolder(file)).map(({ path }) => keyOf(path)));
  return defaults.filter((file) => isFolder(file) || !names.has(keyOf(file.path)));
}

/** The defaults the Brewery keeps, by kind: those it has no file of the same name for. */
function defaultsKept(files: BreweryFiles): Required<FilesByKind> {
  const { defaults = {} } = files;
  return {
    recipes: keptDefaults(files.recipes, defaults.recipes),
    brewers: keptDefaults(files.brewers, defaults.brewers),
    lenses: keptDefaults(files.lenses ?? [], defaults.lenses),
  };
}

/** The files the load reads, by kind: the Brewery's own, then the defaults it keeps. */
export function filesInUse(files: BreweryFiles): Required<FilesByKind> {
  const kept = defaultsKept(files);
  return {
    recipes: [...files.recipes, ...kept.recipes],
    brewers: [...files.brewers, ...kept.brewers],
    lenses: [...(files.lenses ?? []), ...kept.lenses],
  };
}

/**
 * Each Brewery file that replaces a default of the same name, with that default, recipes, then
 * brewers, then lenses.
 */
export function replacedDefaults(
  files: BreweryFiles,
): { own: BreweryFile; replaced: BreweryFile }[] {
  const { defaults = {} } = files;
  const pairs = (own: readonly BreweryFile[], replaceable: readonly BreweryFile[] = []) =>
    own.flatMap((file) => {
      const replaced = isFolder(file)
        ? undefined
        : replaceable.find((found) => !isFolder(found) && keyOf(found.path) === keyOf(file.path));
      return replaced === undefined ? [] : [{ own: file, replaced }];
    });
  return [
    ...pairs(files.recipes, defaults.recipes),
    ...pairs(files.brewers, defaults.brewers),
    ...pairs(files.lenses ?? [], defaults.lenses),
  ];
}

/**
 * The paths of the defaults the Brewery has no file of the same name for, then Foedrum's
 * models.jsonc, which always applies under the Brewery's and is listed, not loaded.
 */
function defaultsInUse(files: BreweryFiles): string[] {
  const { recipes, brewers, lenses } = defaultsKept(files);
  const { models } = files.defaults ?? {};
  return [...recipes, ...brewers, ...lenses, ...(models === undefined ? [] : [models])].map(
    ({ path }) => path,
  );
}

/** The lenses a brewer input reads (`"from": "lens:<folder>/<name>"`, joined by commas), none for any other. */
export const inputLensesOf = (from: string): string[] =>
  from.startsWith('lens:') ? from.slice('lens:'.length).split(',') : [];

/** Each file's checked content, or the problems that make the load fail. */
function readAll<T extends { name: string }>(
  files: readonly BreweryFile[],
  what: 'recipe' | 'brewer',
  read: (text: string) => { valid: true; value: T } | { valid: false; reason: string },
  problems: string[],
): { path: string; value: T }[] {
  return files.flatMap((file) => {
    if ('unreadable' in file) {
      problems.push(`${file.path}: ${file.unreadable}`);
      return [];
    }
    const result = read(file.text);
    if (!result.valid) {
      problems.push(`${file.path}: ${oneLine(result.reason)}`);
      return [];
    }
    const { name } = result.value;
    if (nameOf(file.path) !== name) {
      const folder = file.path.split('/').slice(0, -1).join('/');
      const extension = file.path.slice(file.path.lastIndexOf('.'));
      problems.push(
        `${file.path}: it holds the ${what} "${name}", which belongs in ${folder}/${name}${extension}`,
      );
      return [];
    }
    return [{ path: file.path, value: result.value }];
  });
}

type BrewerStep = Extract<Step, { brewer: string }>;
type CheckStep = Extract<Step, { check: unknown; expect: unknown }>;
type OwnCheckStep = Extract<Step, { check: typeof MEASURE_TEXT | typeof SYSTEM_RUN }>;
type ActionStep = Extract<Step, { action: string }>;
type GateStep = Extract<Step, { gate: string }>;
type ProveStep = Extract<Step, { prove: string }>;
/** A route back: where to, and how often. */
type Route = NonNullable<Extract<Step, { parallel: unknown }>['onFindings']>;

/** A route as the recipe's line keeps it. */
interface LineRoute {
  why: RouteWhy;
  goto: string;
  maxRounds: number;
  perPass: boolean;
  life?: true;
}

/** A step line's `conflict`, from its `onConflict` route. */
const conflictOf = (
  onConflict: Route | undefined,
  why: LineRoute['why'],
  perPass: boolean,
): Pick<LineStep, 'conflict'> =>
  onConflict === undefined ? {} : { conflict: { why, perPass, ...onConflict } };

/** A step the engine runs, as its recipe answers about it. */
interface LineStep {
  id: string;
  when: string | undefined;
  /** A `Duration`. */
  deadline: string;
  stall: Stall | undefined;
  /** Its attempts of the round `attempts` ends in. */
  round: (attempts: readonly Attempt[]) => readonly Attempt[];
  /** Whether it gets another attempt after `attempts`, the last of which failed retryably. */
  mayRetry: (attempts: readonly Attempt[]) => boolean;
  /**
   * Where its onFail (a check), onBlocked findings (a brewer) or onPullRequestFail (the
   * openPullRequest action) route goes, and how often.
   */
  route: LineRoute | undefined;
  /** Its onConflict route, counted apart from `route`; its `why` is the one its attempts carry. */
  conflict?: LineRoute;
  /** A brewer step that runs only when a route sends the batch to it. */
  sentOnly?: true;
  /** A Taster's step's lenses, in its order. */
  lenses?: readonly string[];
  /** A Brett step. */
  brett?: true;
  /** A Taster's step on its own, no child of a group. */
  loneTaster?: true;
  /** A brewer step whose brewer has the docsOnly guard: the recipe's docs step. */
  docs?: true;
  /** The action it is, which the engine runs itself; none for a brewer or a check. */
  action?: RecipeAction;
  /** How old what a delete action removes is, in milliseconds. */
  olderThan?: number;
  /** A check step, a red proof too. */
  isCheck?: true;
  /** A check step that expects its checks to pass: not a red proof. */
  passes?: true;
  /** A red proof's: the step whose tests it proves red. */
  proves?: string;
  /** A prove step's: the step whose list of proposals it proves. */
  provesList?: string;
  /** The parallel group it is a child of. */
  group?: string;
  /** A child of a group that runs again after every round back for findings. */
  everyRound?: true;
  /** A brewer step whose attempts run as a person's session. */
  interactive?: true;
  /**
   * A brewer step whose answer chooses the batch's recipe, accepts proposals by their numbers, or
   * closes a bug report or brews it anyway.
   */
  chooses?: 'recipe' | 'proposals' | 'verdict';
  /** The person's choice that schedules it, which no step continues to. */
  chosenBy?: ChosenBy;
}

/**
 * The deadline of the openPullRequest action: its effects are retried on every pass of the driver
 * until then, through a GitHub rate-limit pause, which lasts an hour at most.
 */
const ACTION_DEADLINE = '2h';
/**
 * How many attempts the action gets in each round of its pull request: one fails only when it has
 * nothing to push.
 */
const ACTION_ATTEMPTS = 3;

/**
 * The round `attempts` ends in: the last attempt and those back to the latest before it
 * whose outcome closes a round; all of them when none did.
 */
const roundOf = (
  attempts: readonly Attempt[],
  closes: (outcome: StepOutcome) => boolean,
): readonly Attempt[] =>
  attempts.slice(
    attempts
      .slice(0, -1)
      .findLastIndex((attempt) => attempt.phase === 'finished' && closes(attempt.outcome)) + 1,
  );

/** Whether a brewer step or an action delivered what it is for: a success, or blocked by findings. */
export const delivered = (outcome: StepOutcome): boolean =>
  outcome.kind === 'succeeded' || onFindings(outcome);

/** The round of a brewer step or an action: its attempts since its latest that delivered. */
export const deliveryRound = (attempts: readonly Attempt[]): readonly Attempt[] =>
  roundOf(attempts, delivered);

/** Whether an action gets another attempt after `attempts`. */
export const actionMayRetry = (attempts: readonly Attempt[]): boolean =>
  deliveryRound(attempts).length < ACTION_ATTEMPTS;

/** The deadline of a check step without one of its own. */
const CHECK_DEADLINE = '30m';

/**
 * How often a check step is tried again after an attempt that read nothing: cancelled, lost, one
 * whose worktree the driver could not make, or one whose check was killed at the step's deadline.
 * A check that read the tree is not tried again: it would read the same.
 */
const CHECK_RETRIES = 3;

/** Whether an outcome holds no reading: cancelled, or retryably failed. */
const noReading = (outcome: StepOutcome): boolean =>
  outcome.kind === 'cancelled' || (outcome.kind === 'failed' && outcome.retryable);

/** The round of a check step: its attempts since its latest that read the tree. */
export const readingRound = (attempts: readonly Attempt[]): readonly Attempt[] =>
  roundOf(attempts, (outcome) => !noReading(outcome));

/** Whether an attempt ended without a reading of its own. */
const readNothing = (attempt: Attempt): boolean =>
  attempt.phase === 'finished' && noReading(attempt.outcome);

/** Whether a check step gets another attempt after `attempts`: those of its round that read nothing. */
export const checkMayRetry = (attempts: readonly Attempt[]): boolean =>
  readingRound(attempts).filter(readNothing).length < CHECK_RETRIES;

/** The recipe's settings after routing, which a `when` may read. */
interface Settings {
  testFirst: boolean;
}

const SETTINGS: ReadonlySet<string> = new Set<keyof Settings>(['testFirst']);

/** The parts of a `when` its schema accepted. */
function partsOf(when: string) {
  const parts = readExpression(when);
  if (parts === undefined) throw new Error(`The expression ${JSON.stringify(when)} is not valid`);
  return parts;
}

/** Why the engine cannot follow `when` yet, or `undefined` when it reads a recipe setting. */
function unfollowedWhen(id: string, when: string): string | undefined {
  const { step, field } = partsOf(when);
  // A step's result is not recorded for a when to read.
  if (step !== 'recipe') {
    return `step "${id}" has a "when" that reads step "${step}", which the engine does not follow yet`;
  }
  if (!SETTINGS.has(field)) {
    return `step "${id}" has a "when" that reads recipe.${field}, which is not a recipe setting`;
  }
  return undefined;
}

/** Whether `when`, which reads a recipe setting, holds for `settings`. */
function holds(when: string, settings: Settings): boolean {
  const { field, compare } = partsOf(when);
  const value = settings[field as keyof Settings];
  if (compare === undefined) return value === true;
  return (String(value) === compare.value) === (compare.op === '==');
}

/** The actions the engine runs, rack's among them. */
const RUN_ACTIONS: ReadonlySet<string> = new Set([
  'openPullRequest',
  'archive',
  'deleteArchives',
  'deleteTemporary',
  'writeLearnings',
  'writeReport',
  'writeFindings',
]);
/** Rack's actions that delete what is older than their `olderThan`. */
const DELETES: ReadonlySet<string> = new Set(['deleteArchives', 'deleteTemporary']);

/**
 * The step, when the engine runs it (a brewer, a check, a human gate, a prove step or an action it
 * runs), else why it does not yet, naming the ADR that says so.
 */
function runnableStep(
  step: Step,
  grouped: boolean,
): BrewerStep | CheckStep | OwnCheckStep | ActionStep | GateStep | ProveStep | string {
  const id = stepId(step);
  const runs =
    'brewer' in step || 'check' in step || 'gate' in step || 'prove' in step
      ? step
      : 'action' in step && RUN_ACTIONS.has(step.action)
        ? step
        : undefined;
  if (runs === undefined) {
    return `step "${id}" is a ${stepKind(step)} step, which the engine does not brew yet`;
  }
  // A parallel group's child has its `when` checked before it comes here.
  const when = grouped || runs.when === undefined ? undefined : unfollowedWhen(id, runs.when);
  if (when !== undefined) return when;
  return runs;
}

/** Whether `brewer` is a Taster: it answers with findings and a verdict. */
const isTaster = (brewer: BrewerFrontmatter): boolean => brewer.output.schema === TASTING;

/** Whether `brewer` is a Stocktaker: it reads the code as it stands, through a `diff/` lens, and gives no verdict. */
const isStocktaker = (brewer: BrewerFrontmatter): boolean => brewer.output.schema === STOCKTAKING;

/** Whether `brewer` is Brett: it proposes mutants, which the engine runs. */
const isBrett = (brewer: BrewerFrontmatter): boolean => brewer.output.schema === MUTANTS;

/**
 * Why a child of a parallel group cannot have `when`, or `undefined` when it can: only a
 * Stocktaker's step is gated, by one field of an earlier step whose brewer is a Watchman, one of
 * `watchmen`, read as it is.
 */
function ungated(
  when: string,
  brewer: BrewerFrontmatter | undefined,
  watchmen: ReadonlySet<string> | undefined,
): string | undefined {
  const { step, field, compare } = partsOf(when);
  if (brewer !== undefined && !isStocktaker(brewer)) {
    return 'has a "when", which the engine does not follow in a parallel group yet';
  }
  if (watchmen?.has(step) !== true) {
    return `has a "when" that reads ${step}.${field}: in a parallel group a "when" names a field of an earlier step whose brewer is a Watchman`;
  }
  return compare === undefined
    ? undefined
    : `has a "when" that compares ${step}.${field}: a Watchman's field is a yes/no, read as it is`;
}

/**
 * Why the lens of a Stocktaker's `step` cannot load: it names one `diff/` lens, which the step gives
 * its brewer as the input `lens`.
 */
function unstocked(step: BrewerStep, brewer: BrewerFrontmatter): string[] {
  const id = stepId(step);
  if (step.lens === undefined) {
    return [
      `step "${id}" has the Stocktaker "${brewer.name}" and no "lens": name the diff/ lens it reads the code through`,
    ];
  }
  if (!step.lens.startsWith('diff/')) {
    return [
      `step "${id}" names the lens "${step.lens}" for the Stocktaker "${brewer.name}", which reads through a lens of lenses/diff/`,
    ];
  }
  return brewer.inputs.some(({ name }) => name === LENS_INPUT)
    ? [
        `step "${id}" gives the Stocktaker "${brewer.name}" its lens as the input "${LENS_INPUT}", which the brewer has already`,
      ]
    : [];
}

/**
 * Why the lens and blocking flag of `step` cannot load with `brewer`: a lens only on a Taster's
 * step, which needs one of diff/ or plan/, or on a Stocktaker's, which needs one of diff/; and
 * blocking only on a Taster's or on Brett's, whose survivors then block it.
 */
function untasted(step: BrewerStep, brewer: BrewerFrontmatter): string[] {
  const id = stepId(step);
  if (!isTaster(brewer)) {
    return [
      ...(step.lens === undefined || isStocktaker(brewer)
        ? []
        : [
            `step "${id}" has a "lens", but its brewer "${brewer.name}" is no Taster: a lens step's brewer answers with the out doc schema "${TASTING}"`,
          ]),
      ...(step.lenses === undefined
        ? []
        : [
            `step "${id}" has "lenses", but its brewer "${brewer.name}" is no Taster: a lens step's brewer answers with the out doc schema "${TASTING}"`,
          ]),
      ...(step.blocking === undefined || isBrett(brewer)
        ? []
        : [`step "${id}" has "blocking", which the engine does not follow yet`]),
      ...(step.onFindings === undefined
        ? []
        : [
            `step "${id}" has "onFindings", but its brewer "${brewer.name}" is no Taster: only a Taster's findings take that route`,
          ]),
      ...(step.everyRound === true
        ? [
            `step "${id}" has "everyRound", but its brewer "${brewer.name}" is no Taster: only a Taster's step in a parallel group with "onFindings" runs again every round; take "everyRound" off`,
          ]
        : []),
      ...(isStocktaker(brewer) ? unstocked(step, brewer) : []),
    ];
  }
  if (step.lens === undefined && step.lenses === undefined) {
    return [
      `step "${id}" has the Taster "${brewer.name}" and no "lens": name the lens it reviews through`,
    ];
  }
  if (brewer.inputs.some(({ name }) => name === LENS_INPUT)) {
    return [
      `step "${id}" gives the Taster "${brewer.name}" its lens as the input "${LENS_INPUT}", which the brewer has already`,
    ];
  }
  return [];
}

/**
 * Why the route of a Taster's `step` cannot load: its findings always go back, along
 * `onFindings` on its parallel group, `grouped`, or on the step when it stands alone, and never by
 * `blocking` or `onBlocked`. A group without a route is refused once, for the group. Only a group's
 * child may say `everyRound`.
 */
function unrouted(step: BrewerStep, group: string | undefined): string[] {
  const id = stepId(step);
  const where = group === undefined ? 'its step' : 'its parallel group';
  const fields = [
    ...(step.blocking === undefined
      ? []
      : [
          `step "${id}" has "blocking": a Taster's findings always go back, along "onFindings" on ${where}`,
        ]),
    ...(step.onBlocked === undefined
      ? []
      : [
          `step "${id}" has "onBlocked": a Taster's findings go back along "onFindings" on ${where}`,
        ]),
  ];
  if (fields.length > 0) return fields;
  if (group !== undefined) {
    return step.onFindings === undefined
      ? []
      : [
          `step "${id}" in the parallel group "${group}" has "onFindings": put it on the group, whose children share its rounds`,
        ];
  }
  // Only a group leaves out a child after a round back.
  if (step.everyRound === true) {
    return [
      `step "${id}" has "everyRound", but is in no parallel group: a Taster's step on its own runs again after every round back; take "everyRound" off`,
    ];
  }
  return step.onFindings === undefined
    ? [
        `step "${id}" is a Taster's step without "onFindings": add "onFindings": { "goto": <a step before it>, "maxRounds": 2 }, where its findings send the batch back`,
      ]
    : [];
}

/**
 * Why `step` and its `brewer` disagree on being a panel: a panel is a person's session whose answer
 * sends points back along `onSendBack`, its one route, and no other step takes that route.
 */
function panelRefusal(step: BrewerStep, brewer: BrewerFrontmatter): string | undefined {
  if (brewer.output.schema !== PILOT_PANEL) {
    return step.onSendBack === undefined
      ? undefined
      : `has "onSendBack", but its brewer "${brewer.name}" does not answer with the out doc schema "${PILOT_PANEL}"`;
  }
  return step.interactive === true && step.onSendBack !== undefined && step.onBlocked === undefined
    ? undefined
    : `has the brewer "${brewer.name}", which answers with the out doc schema "${PILOT_PANEL}": give the step "interactive": true, a "prompt" and "onSendBack": { "goto": <the trial's step>, "maxRounds": 2 }, and no "onBlocked"`;
}

/** The input a lens step's Taster reads its lens from. */
const LENS_INPUT = 'lens';

/** The input a Stocktaker whose step names attack classes reads them from. */
export const CLASSES_INPUT = 'classes';

/** The attack classes a lens names: the bold phrase that opens a line under its "Look for". */
const classesOf = (lens: string): string[] => {
  const found: string[] = [];
  let looking = false;
  for (const line of lens.split('\n')) {
    if (line.startsWith('## ')) looking = line.trimEnd() === '## Look for';
    const heading = looking ? /^\*\*(.+?)\.?\*\*/.exec(line)?.[1] : undefined;
    if (heading !== undefined) found.push(heading);
  }
  return found;
};

/**
 * Why the `classes` of `step` cannot load with `brewer`: only a Stocktaker's step names them, each
 * once, and its brewer reads them as an input the step gives. Whether its lens has them is checked
 * against the lens that loads.
 */
function unclassed(step: BrewerStep, brewer: BrewerFrontmatter): string[] {
  if (step.classes === undefined) return [];
  const id = stepId(step);
  if (!isStocktaker(brewer)) {
    return [
      `step "${id}" has "classes", but its brewer "${brewer.name}" is no Stocktaker: only a brewer that answers with the out doc schema "${STOCKTAKING}" hunts classes`,
    ];
  }
  return [
    ...(new Set(step.classes).size === step.classes.length
      ? []
      : [`step "${id}" names a class twice in "classes": name each once`]),
    ...(brewer.inputs.some(({ name }) => name === CLASSES_INPUT)
      ? [
          `step "${id}" gives the Stocktaker "${brewer.name}" its classes as the input "${CLASSES_INPUT}", which the brewer has already`,
        ]
      : []),
  ];
}

/**
 * The guards the engine follows: the out doc, which the runner requires of every attempt anyway; a
 * commit after the start for a `done` of a brewer that produces commits; and testsUnchanged, which
 * the tests guard checks after the attempt.
 */
const ENFORCED_GUARDS: ReadonlySet<string> = new Set([
  'requiresOutDoc',
  'requiresCommits',
  'testsUnchanged',
  // The survey's wrapper checks the attempt's commits.
  'testMapOnly',
  // The docs guard checks the attempt's commits.
  'docsOnly',
]);

/** What `brewer` asks for that the attempt plan does not carry yet. */
function unplannable(brewer: BrewerFrontmatter): string[] {
  return [
    // Every attempt works in a worktree at the task tree.
    ...(brewer.tree === 'task' ? [] : [`"tree": "${brewer.tree}"`]),
    ...(brewer.skills.length > 0 ? ['"skills"'] : []),
    ...(brewer.mcp.length > 0 ? ['"mcp"'] : []),
    ...(brewer.context === 'repo' ? ['"context": "repo"'] : []),
    ...(brewer.toolbox === undefined ? [] : ['"toolbox"']),
    ...(brewer.doneWhen === undefined ? [] : ['"doneWhen"']),
    ...brewer.guards
      .filter((guard) => !ENFORCED_GUARDS.has(guard))
      .map((guard) => `the guard "${guard}"`),
  ];
}

/**
 * Why a test-first recipe does not prove its tests red before it writes code: it needs a red proof
 * of its first step that commits, and no other step that commits before that proof.
 */
function unproven(recipe: RecipeFile, commits: (step: Step) => boolean): string[] {
  const order = [...walk(recipe.steps, ['steps'])].map(({ step }) => step);
  const first = order.find(commits);
  const proven = first === undefined ? undefined : stepId(first);
  // A red proof's `of`, never a survey's check's.
  const at = order.findIndex(
    (step) => 'of' in step && step.of === proven && 'expect' in step && step.expect === 'fail',
  );
  const proof = order[at];
  if (proven === undefined || proof === undefined) {
    return [
      'it is a test-first recipe without a red proof: add a check step with "expect": "fail" whose "of" names the step that commits the failing tests, or set testFirst: false',
    ];
  }
  return order
    .slice(0, at)
    .filter((step) => commits(step) && stepId(step) !== proven)
    .map(
      (step) =>
        `step "${stepId(step)}" commits before the red proof "${stepId(proof)}" of step "${proven}"`,
    );
}

/**
 * A route as its rounds are counted: where it goes back to, why, and whether per pass or over the
 * batch's life; the other steps a round of the route may go to instead, which count as rounds
 * of the route too; and whether only the rounds since its goto step last started afresh count, as a
 * plan's review does.
 */
export interface CountedRoute {
  why: RouteWhy;
  goto: string;
  perPass: boolean;
  life?: true;
  alsoGoto?: readonly string[];
  sinceFresh?: true;
}

// Where on the batch's path attempt `attempt` of `stepId` started; an attempt that has not
// started is the latest.
const startedAt = (batch: Batch, stepId: string, attempt: number): number => {
  const found = placeOnPath(batch, stepId, attempt);
  return found < 0 ? Infinity : found;
};

const onPath = (batch: Batch, stepId: string, attempt: number): boolean =>
  Number.isFinite(startedAt(batch, stepId, attempt));

// Where the current pass through step `id` of the recipe's `line` began on the batch's path: at
// the latest attempt, of `id` or of a step before it, that the route of a later step scheduled and
// that started, or before the path's start; an attempt that never started, one an earlier Stuck
// abandoned, is not on the path and starts no pass. A person's retry or answer carries the route
// of the attempt it stands in for, and its own place on the path.
const passStart = (batch: Batch, line: readonly string[], id: string): number => {
  const index = line.indexOf(id);
  return Math.max(
    -1,
    ...line.flatMap((entry, position) => {
      const step = batch.steps.get(entry);
      return position > index || step === undefined
        ? []
        : [...step.attempts.keys()]
            .filter((attempt) => {
              const route = roundRouteOf(step, attempt);
              return route !== undefined && line.indexOf(route.from) > index;
            })
            .map((attempt) => startedAt(batch, entry, attempt))
            .filter(Number.isFinite);
    }),
  );
};

/**
 * The rounds `route` of step `id`, in the recipe's `line` of steps, has used, counting the routes
 * from the steps `from`. An onFindings, onBlocked or onFail route counts only those of the batch's
 * latest run from a recipe choice or a rewind, numbered from the goto step's first attempt in that
 * run; an onPullRequestFail route counts over the batch's life, since its rounds are the one pull
 * request's; so does a route marked `life`, a Brett step's; a plan lens step's counts only
 * those since its goto step last started with no route, retry or answer, so a plan a person has made
 * again gets its own; an onConflict route counts as the
 * route beside it does, over its own goto step's attempts. A route counted per pass counts only those of its current pass, since a
 * later step's route last brought the batch back through its step, so every pass has its own
 * rounds. A round is its routed attempt and the retries and answers of it, counted once and placed
 * at the first of them that started; one abandoned before any of them started counts for neither a
 * pass nor a `life` route. The loaded recipe and the tests' fake recipe both count with
 * it. A round the route sent to its `alsoGoto` counts as well.
 */
export const routeRounds = (
  batch: Batch,
  line: readonly string[],
  id: string,
  route: CountedRoute,
  from: readonly string[],
): number =>
  [route.goto, ...(route.alsoGoto ?? [])].reduce(
    (rounds, goto) => rounds + roundsTo(batch, line, id, { ...route, goto }, from),
    0,
  );

/** Whether no route, retry or answer scheduled the attempt. */
const startsAfresh = ({ route, retry, answered }: Attempt): boolean =>
  route === undefined && retry !== true && answered !== true;

/** The rounds of `route` that went to its `goto` step, as `routeRounds` counts them. */
const roundsTo = (
  batch: Batch,
  line: readonly string[],
  id: string,
  route: CountedRoute,
  from: readonly string[],
): number => {
  const goto = batch.steps.get(route.goto);
  if (goto === undefined) return 0;
  const { why } = route;
  const first = why === 'pull_request' || route.life ? 0 : (batch.runStarts?.[route.goto] ?? 0);
  const since = route.perPass ? passStart(batch, line, id) : -1;
  const attempts = [...goto.attempts.values()];
  const fresh = route.sinceFresh ? (attempts.findLast(startsAfresh)?.attempt ?? 0) : 0;
  return attempts.filter((start) => {
    if (roundStartOf(goto, start.attempt) !== start.attempt) return false;
    const round = attempts.filter(({ attempt }) => roundStartOf(goto, attempt) === start.attempt);
    return (
      start.route !== undefined &&
      // A plan lens the recipe lost shared its group's rounds.
      (from.includes(start.route.from) ||
        (route.sinceFresh === true && !line.includes(start.route.from))) &&
      start.route.why === why &&
      start.attempt >= Math.max(first, fresh) &&
      // In a pass or a `life` count, a round a Stuck abandoned before any of it started is no
      // round. A per-run count and the pull request's keep it. The phase check only narrows the
      // type: a finished attempt has no `abandoned`.
      !(
        (route.perPass || route.life) &&
        round.every(
          (attempt) =>
            attempt.phase !== 'finished' &&
            attempt.abandoned === true &&
            !onPath(batch, route.goto, attempt.attempt),
        )
      ) &&
      Math.min(...round.map(({ attempt }) => startedAt(batch, route.goto, attempt))) > since
    );
  }).length;
};

/**
 * A recipe of brewer and check steps in a line, a parallel group's children in its place, and its
 * settings; `groups` holds each group's `when`, if it has one.
 */
function lineRecipe(
  name: string,
  type: RecipeType,
  steps: readonly LineStep[],
  settings: Settings,
  groups: ReadonlyMap<string, string | undefined>,
  concurrency: number | undefined,
): Recipe {
  const byId = new Map(steps.map((entry, index) => [entry.id, { ...entry, index }]));
  const children = new Map(
    [...groups.keys()].map((group) => [
      group,
      steps.filter((entry) => entry.group === group).map(({ id }) => id),
    ]),
  );
  // A group stands where its children are: the batch enters and leaves it as one step.
  const named = (entry: LineStep): string => entry.group ?? entry.id;
  const indexOf = (id: string): number =>
    groups.has(id) ? steps.findLastIndex((entry) => entry.group === id) : at(id).index;
  const opens = steps.find((entry) => entry.action === 'openPullRequest')?.id;
  // The step the first red proof proves, as the testsUnchanged guard reads it.
  const proves = steps.find((entry) => entry.proves !== undefined)?.proves;
  const docs = steps.find((entry) => entry.docs === true)?.id;
  // The last checks before the pull request read the code it will hold: of those the recipe runs
  // by its own settings, not a batch's whose plan turned test-first off.
  const runs = ({ when }: LineStep) => when === undefined || holds(when, settings);
  const merges =
    opens === undefined
      ? undefined
      : steps.findLast((entry) => entry.passes === true && runs(entry))?.id;
  const at = (id: string) => {
    const found = byId.get(id);
    if (found === undefined) throw new Error(`Recipe ${name} has no step ${id}`);
    return found;
  };
  const attemptsOf = (batch: Batch, id: string): readonly Attempt[] => [
    ...(batch.steps.get(id)?.attempts.values() ?? []),
  ];
  // Whether the latest out doc of the Watchman's step that `when` names says no for its field.
  const saidNo = (batch: Batch, when: string): boolean => {
    const { step, field } = partsOf(when);
    return storedFieldsOf(batch, step)?.[field] === false;
  };
  const reviews: Recipe['reviews'] = (group) => {
    const [brett, taster] = (children.get(group) ?? []).toSorted(
      (a, b) => Number(at(b).brett === true) - Number(at(a).brett === true),
    );
    return brett !== undefined && taster !== undefined && at(brett).brett === true
      ? { brett, taster }
      : undefined;
  };
  // A group's children share its findings route's rounds, whichever child sent the batch back, but
  // Brett and the Taster beside each other, which each have a route of their own.
  const line = steps.map(({ id }) => id);
  // A conflict's attempts carry the why of their step's other route: `conflict` asks for it here.
  const routeFor = (id: string, why: RouteWhy): LineRoute | undefined => {
    const { route, conflict } = at(id);
    if (why === 'conflict') return conflict;
    return route?.why === why ? route : undefined;
  };
  const roundsOf: Recipe['rounds'] = (batch, id, why) => {
    const route = routeFor(id, why);
    if (route === undefined) return undefined;
    const { group } = at(id);
    const shared = why === 'findings' && group !== undefined && reviews(group) === undefined;
    const from = shared ? (children.get(group) ?? []) : [id];
    // A findings route may send a round to the proven step instead, for the findings that name its
    // tests, to the docs step, when every finding names a doc, or past its step when the batch
    // skipped that one with test-first off.
    const alsoGoto =
      why === 'findings'
        ? [proves, docs, ranPastTestFirst(recipe, batch, id)].flatMap((other) =>
            other === undefined || other === route.goto ? [] : [other],
          )
        : [];
    const sinceFresh = reviewsPlan(recipe, id) ? { sinceFresh: true as const } : {};
    return routeRounds(batch, line, id, { ...route, alsoGoto, ...sinceFresh }, from);
  };
  const recipe: Recipe = {
    type,
    ...(docs === undefined ? {} : { docs }),
    ...(concurrency === undefined ? {} : { concurrency }),
    proofBefore: (id) => {
      const entry = byId.get(id);
      const before = entry?.loneTaster === true ? steps[entry.index - 1] : undefined;
      return before?.proves === undefined ? undefined : { red: before.id, proven: before.proves };
    },
    // A recipe has at least one step (its schema).
    firstStep: steps[0] === undefined ? '' : named(steps[0]),
    steps: line,
    has: (id) => byId.has(id) || groups.has(id),
    children: (id) => children.get(id),
    reviews,
    group: (id) => byId.get(id)?.group,
    lenses: (id) => byId.get(id)?.lenses ?? [],
    everyRound: (id) => byId.get(id)?.everyRound === true,
    interactive: (id) => byId.get(id)?.interactive === true,
    choosesRecipe: (id) => byId.get(id)?.chooses === 'recipe',
    choosesProposals: (id) => byId.get(id)?.chooses === 'proposals',
    choosesVerdict: (id) => byId.get(id)?.chooses === 'verdict',
    proveStep: (id) => steps.find((entry) => entry.provesList === id)?.id,
    chosen: (option) => steps.find((entry) => entry.chosenBy === option)?.id,
    action: (id) => at(id).action,
    // A group is no check, and no step of the line.
    check: (id) => byId.get(id)?.isCheck === true,
    olderThan: (id) => at(id).olderThan,
    mergesBase: (id) => id === merges,
    proven: (id) => id === proves,
    proofOf: (id) => steps.find((entry) => entry.proves === id)?.id,
    deadlineMs: (id) => durationMs(at(id).deadline),
    stall: (id) => at(id).stall,
    skip: (batch, id) => {
      // Passed over in the normal order, whatever its `when`; only a route sends the batch to it.
      if (!groups.has(id) && at(id).sentOnly === true) return ONLY_WHEN_SENT;
      const when = groups.has(id) ? groups.get(id) : at(id).when;
      if (when === undefined) return undefined;
      // A group's child reads a Watchman's field, not a recipe setting.
      if (byId.get(id)?.group !== undefined) return saidNo(batch, when) ? when : undefined;
      // A sub-order whose approved plan turned test-first off brews without it.
      const read = batch.testFirstOff === undefined ? settings : { ...settings, testFirst: false };
      return holds(when, read) ? undefined : when;
    },
    after: (_batch, id) => {
      // Neither is a step a person's choice schedules, nor a prove step, which only the end of the
      // list it proves schedules with a proof.
      const next = steps
        .slice(indexOf(id) + 1)
        .find((entry) => entry.chosenBy === undefined && entry.provesList === undefined);
      if (next !== undefined) return { kind: 'step', stepId: named(next) };
      // The batch goes on tap with the pull request of its action, which is the last step.
      return opens === undefined
        ? { kind: 'done', pullRequests: [] }
        : { kind: 'done', pullRequests: [], opens };
    },
    mayRetry: (batch, id) => at(id).mayRetry(attemptsOf(batch, id)),
    roundAttempts: (batch, id) => at(id).round(attemptsOf(batch, id)).length,
    loopBack: (batch, id, why) => {
      const route = routeFor(id, why);
      const rounds = roundsOf(batch, id, why);
      if (route === undefined || rounds === undefined) return undefined;
      return rounds < route.maxRounds ? route.goto : undefined;
    },
    rounds: roundsOf,
    maxRounds: (id, why) => routeFor(id, why)?.maxRounds,
    routesTo: (id, why) => routeFor(id, why)?.goto,
  };
  return recipe;
}

/**
 * Why a prove step of `order` cannot prove a list: the step it names does not choose proposals, or
 * does not come right before it, since the answer to the list goes on after the prove step.
 */
function unproposed(order: readonly Step[]): string[] {
  return order.flatMap((step, index) => {
    if (!('prove' in step)) return [];
    const listed = order.find(
      (each) => 'brewer' in each && stepId(each) === step.prove && each.chooses === 'proposals',
    );
    if (listed === undefined) {
      return [
        `step "${step.id}" proves the list of step "${step.prove}", which does not have "chooses": "proposals"`,
      ];
    }
    return order[index - 1] === listed
      ? []
      : [
          `step "${step.id}" proves the list of step "${step.prove}", so it comes right after it: the answer to the list goes on after the prove step`,
        ];
  });
}

/** Why the steps of `order` cannot be chosen: two steps chosen by the same option. */
function chosenTwice(order: readonly Step[]): string[] {
  const chosen = new Map<string, string[]>();
  for (const step of order) {
    if (!('brewer' in step) || step.chosenBy === undefined) continue;
    chosen.set(step.chosenBy, [...(chosen.get(step.chosenBy) ?? []), stepId(step)]);
  }
  return [...chosen].flatMap(([option, [first, ...rest]]) =>
    rest.map(
      (other) =>
        `steps "${first}" and "${other}" are both chosen by ${option}: a person's choice schedules one step`,
    ),
  );
}

/** A step that loaded: its line, and the brewer or check it runs. */
interface LoadedStep {
  line: LineStep;
  brewer?: StepBrewer;
  check?: StepCheck;
}

/**
 * A step that loaded, or the problems that refuse it, without its file's path: none when what
 * refuses it is reported as a file of its own.
 */
type StepLoad = LoadedStep | string[];

/** What a brewer step loads against: the brewers and lenses read. */
interface Shelf {
  brewers: ReadonlyMap<string, ShelvedBrewer>;
  /** The name of every brewer file, also one that did not load. */
  brewerNames: ReadonlySet<string>;
  lenses: ReadonlyMap<string, Lens>;
  /** Whether a lens that did not load is not reported as its own file or folder. */
  unreported: (lens: string) => boolean;
}

/**
 * Why a step's deadline cannot load: the Duration schema has no upper bound, and a deadline past
 * what a time can hold would throw when the step is scheduled, naming no file.
 */
function tooLong(id: string, deadline: string): string | undefined {
  return durationMs(deadline) <= MAX_DEADLINE_MS
    ? undefined
    : `step "${id}" has a deadline of ${deadline}, longer than 365 days`;
}

/** Why a step that is not a delete may not have `olderThan`. */
const strayOlderThan = (id: string): string =>
  `step "${id}" has "olderThan", which only deleteArchives and deleteTemporary read`;

/**
 * The line of an action other than openPullRequest: a delete needs its `olderThan`, and no other
 * action takes one.
 */
function rackLine(step: ActionStep): StepLoad {
  const id = stepId(step);
  const deletes = DELETES.has(step.action);
  if (deletes !== (step.olderThan !== undefined)) {
    return [
      deletes
        ? `step "${id}" is a ${step.action} action with no "olderThan": say how old what it deletes is`
        : strayOlderThan(id),
    ];
  }
  const line: LineStep = {
    id,
    when: step.when,
    deadline: ACTION_DEADLINE,
    stall: undefined,
    round: deliveryRound,
    mayRetry: actionMayRetry,
    route: undefined,
    action: step.action as RecipeAction,
    ...(step.olderThan === undefined ? {} : { olderThan: durationMs(step.olderThan) }),
  };
  return { line };
}

/**
 * A human gate's line: an attempt the driver ends at once, within the gate's deadline,
 * after which the batch waits Stuck for a person's approve.
 */
function gateLine(step: GateStep): StepLoad {
  const long = tooLong(step.id, step.deadline);
  if (long !== undefined) return [long];
  const line: LineStep = {
    id: step.id,
    when: step.when,
    deadline: step.deadline,
    stall: undefined,
    round: deliveryRound,
    mayRetry: actionMayRetry,
    route: undefined,
    action: 'gate',
  };
  return { line };
}

/** The deadline of a prove attempt, which the list it proves waits for. */
const PROVE_DEADLINE = '1h';

/**
 * A prove step's line: the end of the list it proves schedules its attempts, one for each rule, and
 * the list is asked once they all ended.
 */
function proveLine(step: ProveStep): StepLoad {
  const line: LineStep = {
    id: step.id,
    when: step.when,
    deadline: PROVE_DEADLINE,
    stall: undefined,
    round: deliveryRound,
    mayRetry: actionMayRetry,
    route: undefined,
    provesList: step.prove,
  };
  return { line };
}

/** The openPullRequest action's line, when it is the recipe's `last` step. */
function actionLine(step: ActionStep, last: boolean): StepLoad {
  const id = stepId(step);
  if (step.olderThan !== undefined) return [strayOlderThan(id)];
  // The pull request holds the commits of the steps before it; none may come after it.
  if (!last) {
    return [`step "${id}" opens the pull request, so it must be the last step of the recipe`];
  }
  const line: LineStep = {
    id,
    when: step.when,
    deadline: ACTION_DEADLINE,
    // An action makes no progress the runner could see; its deadline covers it.
    stall: undefined,
    round: deliveryRound,
    // The attempts of this round: an action never blocks by findings.
    mayRetry: actionMayRetry,
    route:
      step.onPullRequestFail === undefined
        ? undefined
        : { why: 'pull_request', perPass: false, ...step.onPullRequestFail },
    // Over the batch's life, as the pull request's checks' rounds are.
    ...conflictOf(step.onConflict, 'pull_request', false),
    action: 'openPullRequest',
  };
  return { line };
}

/** The line of a check step of either kind, or why its deadline is too long. */
function checkStepLine(step: CheckStep | OwnCheckStep): LineStep | string {
  const id = stepId(step);
  const deadline = step.deadline ?? CHECK_DEADLINE;
  const long = tooLong(id, deadline);
  if (long !== undefined) return long;
  const { onFail } = step;
  return {
    id,
    when: step.when,
    deadline,
    stall: undefined,
    round: readingRound,
    mayRetry: checkMayRetry,
    route: onFail === undefined ? undefined : { why: 'failed', perPass: true, ...onFail },
    isCheck: true,
  };
}

/** A check step's line and checks. */
function checkLine(step: CheckStep): StepLoad {
  const base = checkStepLine(step);
  if (typeof base === 'string') return [base];
  const { onFail } = step;
  const line: LineStep = {
    ...base,
    // Per pass, as the failed checks' rounds are.
    ...(step.expect === 'pass' ? conflictOf(step.onConflict, 'failed', true) : {}),
    ...(step.expect === 'fail' ? { proves: step.of } : { passes: true as const }),
  };
  const checks = Array.isArray(step.check) ? step.check : [step.check];
  if (step.of === undefined) return { line, check: { checks } };
  if (step.expect === 'fail') return { line, check: { checks, of: step.of } };
  // Only the rounds back to the survey it reads are its rounds.
  const maxRounds = onFail?.goto === step.of ? onFail.maxRounds : 0;
  return { line, check: { checks, surveys: { of: step.of, maxRounds } } };
}

export const isOwnCheck = (step: CheckStep | OwnCheckStep): step is OwnCheckStep =>
  step.check === MEASURE_TEXT || step.check === SYSTEM_RUN;

/**
 * The line and check of a step that measures text or runs the system: it runs none of the
 * repository's check commands, and it is no passing check that merges the base, since what it reads
 * is the batch's own or a claimed pull request's head.
 */
function ownCheckLine(step: OwnCheckStep): StepLoad {
  const line = checkStepLine(step);
  if (typeof line === 'string') return [line];
  const own =
    step.check === MEASURE_TEXT ? { measures: true as const } : { runsSystem: true as const };
  return { line, check: { checks: [], ...own } };
}

/**
 * Why a brewer step cannot be a child of a parallel group, or `undefined` when it can: no child
 * writes the task tree beside its siblings, nor holds the terminal while they run, nor waits for a
 * person's answer.
 */
function ungrouped(
  step: BrewerStep,
  brewer: BrewerFrontmatter,
  besideBrett: boolean,
): string | undefined {
  if (step.interactive === true) {
    return 'is interactive: a parallel group runs its children side by side, and a session needs the terminal to itself';
  }
  if (step.chooses !== undefined) {
    return `has "chooses": "${step.chooses}": a step whose answer a person gives cannot be a child of a parallel group, which goes on only when every child has ended, and a question is no end`;
  }
  if (isBrett(brewer)) {
    return besideBrett
      ? undefined
      : `has the brewer "${brewer.name}", whose mutants run in a parallel group only beside one Taster: give the group that step and one Taster's step, and nothing else`;
  }
  if (!isTaster(brewer) && !isStocktaker(brewer)) {
    return `has the brewer "${brewer.name}", which is no Taster: a parallel group runs Tasters' lens steps`;
  }
  if (brewer.produces === 'commits') {
    return `has the Taster "${brewer.name}", which produces commits: no child of a parallel group writes the task tree`;
  }
  return undefined;
}

/** The step's one lens, or its lenses together. */
const lensesOf = (step: BrewerStep): readonly string[] =>
  step.lenses ?? (step.lens === undefined ? [] : [step.lens]);

/** A brewer step's line and brewer, a Taster's with its lenses, in `group` if any. */
function brewerLine(
  step: BrewerStep,
  group: string | undefined,
  groupRoute: Route | undefined,
  shelf: Shelf,
  guest: boolean,
  besideBrett: boolean,
): StepLoad {
  const id = stepId(step);
  const shelved = shelf.brewers.get(step.brewer);
  if (shelved === undefined) {
    return shelf.brewerNames.has(step.brewer)
      ? []
      : [
          `it names no brewer "${step.brewer}" that the Brewery's brewers/ or Foedrum's defaults have`,
        ];
  }
  // The step's model and effort are the brewer's on this step, the one place they are named: all
  // that reads an attempt's model or effort reads this brewer. So is its houseYeast, when it sets
  // one over the brewer file's.
  const { model, effort, houseYeast = shelved.brewer.houseYeast } = step;
  if (model === undefined || effort === undefined) {
    return [
      ...(model === undefined ? ['model'] : []),
      ...(effort === undefined ? ['effort'] : []),
    ].map(
      (field) =>
        `step "${id}" of the brewer "${step.brewer}" names no "${field}": every brewer step names its model level and its effort`,
    );
  }
  const found: StepBrewer = {
    ...shelved,
    brewer: { ...shelved.brewer, model, effort, houseYeast },
    ...(step.agent === undefined ? {} : { agent: step.agent }),
  };
  const { brewer } = found;
  const refused = unplannable(brewer);
  if (refused.length > 0) {
    return refused.map(
      (what) =>
        `step "${id}" has the brewer "${brewer.name}", with ${what}, which the engine does not follow yet`,
    );
  }
  const apart = group === undefined ? undefined : ungrouped(step, brewer, besideBrett);
  if (apart !== undefined) return [`step "${id}" in the parallel group "${group}" ${apart}`];
  if (step.interactive === true && (step.lens ?? step.lenses) !== undefined) {
    const field = step.lens === undefined ? 'lenses' : 'lens';
    return [
      `step "${id}" is interactive and has a "${field}": a lens step is a Taster's headless review`,
    ];
  }
  // Only a person's answer to a recipe choice's question chooses the recipe, only one to a
  // learning list's accepts its proposals, and only one to an infection verdict's closes or brews.
  const choosing =
    brewer.output.schema === RECIPE_CHOICE
      ? 'recipe'
      : brewer.output.schema === LEARNING_LIST
        ? 'proposals'
        : brewer.output.schema === INFECTION_VERDICT
          ? 'verdict'
          : undefined;
  if (choosing !== undefined && choosing !== step.chooses) {
    const schema = CHOOSES[choosing];
    return [
      `step "${id}" has the brewer "${brewer.name}", which answers with the out doc schema "${schema}": give the step "chooses": "${choosing}"`,
    ];
  }
  if (choosing === undefined && step.chooses !== undefined) {
    const schema = CHOOSES[step.chooses];
    return [
      `step "${id}" has "chooses", but its brewer "${brewer.name}" does not answer with the out doc schema "${schema}"`,
    ];
  }
  const mispanelled = panelRefusal(step, brewer);
  if (mispanelled !== undefined) return [`step "${id}" ${mispanelled}`];
  const refusedLens = [
    ...untasted(step, brewer),
    ...unclassed(step, brewer),
    ...(step.doneWhenChecks === undefined ||
    brewer.output.schema === PLAN ||
    brewer.output.schema === STOCKTAKE_PLAN
      ? []
      : [
          `step "${id}" has "doneWhenChecks", but its brewer "${brewer.name}" writes no plan: only a step whose brewer answers with the out doc schema "${PLAN}" or "${STOCKTAKE_PLAN}" lists checks`,
        ]),
    ...((step.doneWhenChecks ?? 0) > MOST_DONE_WHEN_CHECKS
      ? [
          `step "${id}" has "doneWhenChecks" ${step.doneWhenChecks}, past the ceiling of ${MOST_DONE_WHEN_CHECKS}: no sub-order lists more checks, so its sub-issue fits on GitHub`,
        ]
      : []),
    ...(step.outsideQuestions === undefined || choosing === 'recipe'
      ? []
      : [
          `step "${id}" has "outsideQuestions", but its brewer "${brewer.name}" chooses no recipe: only a step whose brewer answers with the out doc schema "${RECIPE_CHOICE}" lists outside questions`,
        ]),
    // A guest recipe's findings go nowhere: nothing in it writes.
    ...(isTaster(brewer) && !guest ? unrouted(step, group) : []),
  ];
  const named = lensesOf(step);
  if (refusedLens.length === 0) {
    for (const name of named) {
      // A lens whose file or folder has a problem of its own is reported once, as that.
      if (shelf.lenses.has(name) || !shelf.unreported(name)) continue;
      refusedLens.push(
        `step "${id}" names the lens "${name}", which neither the Brewery's lenses/ nor Foedrum's defaults have`,
      );
    }
  }
  const stepLensFiles = named.flatMap((name) => shelf.lenses.get(name) ?? []);
  if (refusedLens.length > 0 || stepLensFiles.length < named.length) return refusedLens;
  const headed = new Set(stepLensFiles.flatMap(({ text }) => classesOf(text)));
  const unheaded = (step.classes ?? []).filter((name) => !headed.has(name));
  if (unheaded.length > 0) {
    const shown = unheaded.map((name) => JSON.stringify(name)).join(', ');
    return [
      `step "${id}" names in "classes" ${shown}: a class is a bold heading under "## Look for" of the lens "${step.lens}", which has no such one`,
    ];
  }
  const deadline = step.deadline ?? brewer.deadline;
  const long = tooLong(id, deadline);
  if (long !== undefined) return [long];
  // A Taster's findings go back along its group's route, or its own.
  const findings = isTaster(brewer) ? (groupRoute ?? step.onFindings) : step.onBlocked?.findings;
  const line: LineStep = {
    id,
    when: step.when,
    deadline,
    stall: brewer.stall,
    round: deliveryRound,
    // Each round a route, a person's choice or a person's retry brings it to has its brewer's
    // attempts afresh; a failure closes no round, so a step that keeps failing ends Stuck.
    mayRetry: (attempts) => deliveryRound(attempts).length < brewer.maxAttempts,
    // A Taster's rounds count per run, a Brett step's over the batch's life, any other's per pass.
    route:
      step.onSendBack !== undefined
        ? { why: 'panel', perPass: true, ...step.onSendBack }
        : findings === undefined
          ? undefined
          : {
              why: 'findings',
              perPass: !isTaster(brewer) && !isBrett(brewer),
              ...(isBrett(brewer) ? { life: true as const } : {}),
              ...findings,
            },
    ...(step.onlyWhenSent === true ? { sentOnly: true as const } : {}),
    ...(isTaster(brewer) ? { lenses: named } : {}),
    ...(isTaster(brewer) && group === undefined ? { loneTaster: true as const } : {}),
    ...(isBrett(brewer) ? { brett: true as const } : {}),
    ...(brewer.guards.includes('docsOnly') ? { docs: true as const } : {}),
    ...(group === undefined ? {} : { group }),
    ...(group !== undefined && step.everyRound === true ? { everyRound: true } : {}),
    ...(step.interactive === true ? { interactive: true } : {}),
    ...(choosing === undefined ? {} : { chooses: choosing }),
    ...(step.chosenBy === undefined ? {} : { chosenBy: step.chosenBy }),
  };
  const [first] = stepLensFiles;
  if (first === undefined) {
    const { prompt, chosenBy } = step;
    // A Brett step that blocks: its survivors block it by findings.
    const blocked = step.blocking === undefined ? found : { ...found, blocking: step.blocking };
    const { doneWhenChecks, outsideQuestions } = step;
    const stepBrewer = {
      ...blocked,
      ...(doneWhenChecks === undefined ? {} : { doneWhenChecks }),
      ...(outsideQuestions === undefined ? {} : { outsideQuestions }),
    };
    if (prompt === undefined) return { line, brewer: stepBrewer };
    const chosen = chosenBy === undefined ? {} : { chosenBy };
    return { line, brewer: { ...stepBrewer, interactive: { prompt }, ...chosen } };
  }
  // A Taster reads its step's lens as the lens input, and a step's lenses together as that one
  // input, which names each: no lens name holds a comma.
  const names = stepLensFiles.map(({ name }) => name);
  const from = `lens:${names.join(',')}`;
  const input = { name: LENS_INPUT, from, trusted: false } as const;
  const tasting: StepBrewer = {
    ...found,
    brewer: { ...brewer, inputs: [...brewer.inputs, input] },
    lenses: new Map([
      ...(found.lenses ?? []),
      ...stepLensFiles.map((lens): [string, Lens] => [lens.name, lens]),
    ]),
    ...(step.lenses === undefined ? { lens: first.name } : { together: names }),
    ...(step.classes === undefined ? {} : { classes: step.classes }),
    // A routed Taster's changes hold the batch up and go back; an approval with findings does not.
    blocking: findings !== undefined,
    // The Taster beside Brett reviews and sends its findings back as one on its own.
    ...(group === undefined || besideBrett ? {} : { group }),
  };
  return { line, brewer: tasting };
}

/** A step of a recipe's line: its place in the recipe, and the parallel group it is a child of. */
interface ListedStep {
  step: Step;
  index: number;
  group?: string;
  /** The group's onFindings route, which its children share. */
  groupRoute?: Route;
  /** On a child of a group of one Brett step and one Taster's: that it is. */
  besideBrett?: true;
  /** On a group's child: the Watchman steps before the group, whose fields its `when` may name. */
  watchmen?: ReadonlySet<string>;
}

/** The brewer `step` names, when the shelf has it. */
const brewerOfStep = (step: Step, { brewers }: Shelf): BrewerFrontmatter | undefined => {
  const name = stepBrewerName(step);
  return name === undefined ? undefined : brewers.get(name)?.brewer;
};

/**
 * The step `listed` as the engine runs it, when it does; `last` when it is the recipe's last,
 * `guest` when the recipe is a guest's.
 */
function loadStep(
  { step, group, groupRoute, watchmen, besideBrett }: ListedStep,
  last: boolean,
  shelf: Shelf,
  guest: boolean,
): StepLoad {
  if (group !== undefined && step.when !== undefined) {
    const why = ungated(step.when, brewerOfStep(step, shelf), watchmen);
    if (why !== undefined)
      return [`step "${stepId(step)}" in the parallel group "${group}" ${why}`];
  }
  // A group schedules every child at once: no child waits for a route to send the batch.
  if (group !== undefined && 'onlyWhenSent' in step && step.onlyWhenSent === true) {
    return [
      `step "${stepId(step)}" in the parallel group "${group}" has "onlyWhenSent", which the engine does not follow in a parallel group`,
    ];
  }
  const runnable = runnableStep(step, group !== undefined);
  if (typeof runnable === 'string') return [runnable];
  if ('gate' in runnable) return gateLine(runnable);
  if ('prove' in runnable) return proveLine(runnable);
  if ('action' in runnable) {
    return runnable.action === 'openPullRequest' ? actionLine(runnable, last) : rackLine(runnable);
  }
  if ('check' in runnable) {
    return isOwnCheck(runnable) ? ownCheckLine(runnable) : checkLine(runnable);
  }
  return brewerLine(runnable, group, groupRoute, shelf, guest, besideBrett === true);
}

/** Where a step's route back goes, when it has one. */
function routeBack(step: Step): string | undefined {
  if ('onFindings' in step && step.onFindings !== undefined) return step.onFindings.goto;
  if ('onFail' in step) return step.onFail?.goto;
  if ('onBlocked' in step) return step.onBlocked?.findings.goto;
  if ('onPullRequestFail' in step) return step.onPullRequestFail?.goto;
  return undefined;
}

/** Where a step's conflict route goes back to, when it has one. */
const conflictBack = (step: Step): string | undefined =>
  'onConflict' in step ? step.onConflict?.goto : undefined;

/**
 * Why a step of `recipe` routes back to a parallel group: no attempt runs a group, so a
 * route back to one would schedule nothing it could run.
 */
function groupRoutes(recipe: RecipeFile): string[] {
  const groupIds = new Set(recipe.steps.flatMap((step) => ('parallel' in step ? [step.id] : [])));
  return [...walk(recipe.steps, ['steps'])].flatMap(({ step }) =>
    [routeBack(step), conflictBack(step)].flatMap((goto) =>
      goto === undefined || !groupIds.has(goto)
        ? []
        : [
            `step "${stepId(step)}" routes back to the parallel group "${goto}": route to one of the steps before it`,
          ],
    ),
  );
}

/**
 * The steps of `recipe` in a line, a parallel group's children as steps of their own in its place,
 * each group's `when`, and why a group's `when` cannot load. A group needs `onFindings` when a
 * child is a Taster: a group of Stocktakers has no route, since no one's findings go back.
 */
function listSteps(
  recipe: RecipeFile,
  shelf: Shelf,
): {
  listed: ListedStep[];
  groups: Map<string, string | undefined>;
  problems: string[];
} {
  const groups = new Map<string, string | undefined>();
  const problems: string[] = [];
  const listed = recipe.steps.flatMap((step, index): ListedStep[] => {
    if (!('parallel' in step)) return [{ step, index }];
    const unfollowed = step.when === undefined ? undefined : unfollowedWhen(step.id, step.when);
    if (unfollowed !== undefined) problems.push(unfollowed);
    groups.set(step.id, step.when);
    const { onFindings } = step;
    const count = (is: (brewer: BrewerFrontmatter) => boolean): number =>
      step.parallel.filter((child) => {
        const found = shelf.brewers.get(child.brewer);
        return found !== undefined && is(found.brewer);
      }).length;
    const tasters = count(isTaster);
    const besideBrett = step.parallel.length === 2 && tasters === 1 && count(isBrett) === 1;
    if (onFindings === undefined && tasters > 0) {
      problems.push(
        `step "${step.id}" is a parallel group of Tasters without "onFindings": add "onFindings": { "goto": <a step before the group>, "maxRounds": 2 }, where their findings send the batch back`,
      );
    }
    const watches = (earlier: Step): boolean =>
      brewerOfStep(earlier, shelf)?.output.schema === THREAT_MODEL;
    const watchmen = new Set(recipe.steps.slice(0, index).filter(watches).map(stepId));
    return step.parallel.map((child) => ({
      step: child,
      index,
      group: step.id,
      watchmen,
      ...(besideBrett ? { besideBrett: true as const } : {}),
      ...(onFindings === undefined ? {} : { groupRoute: onFindings }),
    }));
  });
  return { listed, groups, problems };
}

/**
 * Why a lens of a step in `order` is in the wrong folder: a step with a lens reviews a
 * diff once a step before it commits, else a plan, and each of its lenses must say the
 * same; a guest recipe's always reviews a diff, the pull request's. A Stocktaker's step reviews no
 * change or plan, only reads the code through its diff/ lens, wherever it stands.
 */
function misfolded(
  order: readonly Step[],
  commits: (step: Step) => boolean,
  stocktakes: (step: Step) => boolean,
  guest: boolean,
): string[] {
  return order.flatMap((step, at) => {
    if (!('brewer' in step) || stocktakes(step)) return [];
    const named = lensesOf(step);
    const committed = order.slice(0, at).find(commits);
    const reviews = guest || committed !== undefined ? 'diff' : 'plan';
    const since =
      committed !== undefined
        ? `step "${stepId(committed)}" before it commits`
        : guest
          ? 'the recipe is a guest recipe'
          : 'no step before it commits';
    const other = reviews === 'plan' ? 'diff' : 'plan';
    return named
      .filter((lens) => !lens.startsWith(`${reviews}/`))
      .map(
        (lens) =>
          `step "${stepId(step)}" reviews a ${reviews}, since ${since}, and names the lens "${lens}", which reviews a ${other}: name a lens of lenses/${reviews}/`,
      );
  });
}

/** The red proofs of `order`, and the step whose tests each proves. */
const proofsOf = (order: readonly Step[]): { id: string; of: string }[] =>
  order.flatMap((step) =>
    'of' in step && step.of !== undefined && step.expect === 'fail'
      ? [{ id: stepId(step), of: step.of }]
      : [],
  );

/**
 * Why a check of `order` that reads a survey's map cannot: its `of` names no earlier
 * step whose brewer answers with the out doc schema "survey", or it runs no test check.
 */
function unsurveyed(order: readonly Step[], surveys: (step: Step) => boolean): string[] {
  return order.flatMap((step, at) => {
    if (!('check' in step && 'of' in step) || step.of === undefined || step.expect !== 'pass') {
      return [];
    }
    const { of } = step;
    const id = stepId(step);
    const surveyed = order.slice(0, at).find((each) => stepId(each) === of);
    const checks = [step.check].flat();
    return [
      ...(surveyed !== undefined && surveys(surveyed)
        ? []
        : [
            `step "${id}" reads the test map of step "${of}", which is no earlier step whose brewer answers with the out doc schema "${SURVEY}"`,
          ]),
      ...(checks.includes('test')
        ? []
        : [
            `step "${id}" reads the test map of survey "${of}" against one run, so its checks must include "test"`,
          ]),
    ];
  });
}

/**
 * Why a red proof of `order` cannot find its tests: it finds them in what its step
 * committed.
 */
function ofNothing(order: readonly Step[], commits: (step: Step) => boolean): string[] {
  return proofsOf(order)
    .filter(({ of }) => {
      const proven = order.find((step) => stepId(step) === of);
      return proven === undefined || !commits(proven);
    })
    .map(
      ({ id, of }) => `step "${id}" proves the tests of step "${of}", whose brewer commits nothing`,
    );
}

/**
 * Why the commits of a step of `order` would be lost: the cleanup of an ended batch
 * deletes its attempt branches, and only a pull request keeps the commits. A recipe whose action
 * is not last is refused for its place.
 */
function unopened(
  recipe: RecipeFile,
  order: readonly Step[],
  commits: (step: Step) => boolean,
): string[] {
  const opens = recipe.steps.some((step) => 'action' in step && step.action === 'openPullRequest');
  return (opens ? [] : order.filter(commits)).map(
    (step) =>
      `step "${stepId(step)}" has the brewer "${stepBrewerName(step)}", which produces commits, and no step opens a pull request with them: end the recipe with { "action": "openPullRequest" }`,
  );
}

/**
 * The check steps of `order` whose `onConflict` route never fires: only the last passing check
 * before the openPullRequest action merges the base, so only it meets a conflict.
 */
function unmergedConflicts(
  recipe: RecipeFile,
  order: readonly Step[],
  settings: Settings,
): string[] {
  const opens = recipe.steps.some((step) => 'action' in step && step.action === 'openPullRequest');
  const merges = opens
    ? order.findLast(
        (step) =>
          'check' in step &&
          'expect' in step &&
          step.expect === 'pass' &&
          (step.when === undefined || holds(step.when, settings)),
      )
    : undefined;
  return order
    .filter((step) => 'check' in step && 'onConflict' in step && step !== merges)
    .map(
      (step) =>
        `step "${stepId(step)}" has "onConflict", which only the last passing check before the openPullRequest action follows, since the base merges there`,
    );
}

/**
 * The lenses of `files` by name, whether a lens that did not load is not reported as its own file
 * or folder, and the problems of the files.
 */
function readLenses(files: readonly BreweryFile[]): {
  lenses: Map<string, Lens>;
  unreported: (lens: string) => boolean;
  problems: string[];
} {
  const problems: string[] = [];
  // A lens has no frontmatter: its folder and file name are its name, and its text is
  // all of it.
  const lenses = new Map<string, Lens>();
  // A lens whose file has a problem of its own is reported once, as that file.
  const brokenLenses = new Set<string>();
  // A lens folder that could not be read may hold any lens: no brewer is told it lacks one.
  const lensFolderUnread = files.some((file) => 'unreadable' in file && isFolder(file));
  for (const file of files) {
    const name = keyOf(file.path);
    if (!isFolder(file) && !name.includes('/')) {
      // A lens directly in lenses/: its folder says what it reviews, and it has none.
      const folder = file.path.slice(0, file.path.lastIndexOf('/'));
      problems.push(
        `${file.path}: a lens belongs in ${folder}/diff/, to review a diff, or ${folder}/plan/, to review a plan`,
      );
    } else if ('unreadable' in file) {
      problems.push(`${file.path}: ${file.unreadable}`);
      brokenLenses.add(name);
    } else if (Buffer.byteLength(file.text, 'utf8') > MAX_INPUT_BYTES) {
      problems.push(
        `${file.path}: it is larger than ${MAX_INPUT_BYTES} bytes, the limit of a brewer's input`,
      );
      brokenLenses.add(name);
    } else {
      lenses.set(name, { name, path: file.path, text: file.text });
    }
  }
  const unreported = (name: string) => !lensFolderUnread && !brokenLenses.has(name);
  return { lenses, unreported, problems };
}

/** The out-doc schemas Foedrum reads with keys of its own: none takes a brewer's `output.fields`. */
const BUILT_IN_OUT_DOCS: ReadonlySet<string> = new Set([
  AUDIT,
  TASTING,
  PULL_REQUEST,
  FINING,
  POLISHING,
  NIP,
  GAUGE,
  PLAN,
  STOCKTAKE_PLAN,
  RECIPE_CHOICE,
  LEARNING_LIST,
  INFECTION_VERDICT,
  SURVEY,
  MUTANTS,
  LAB_TECH,
  STOCKTAKING,
  REFUTATION,
  SANITIZED,
  SCOUTING,
  THREAT_MODEL,
  PILOT_SCOPE,
  PILOT_FINDINGS,
  PILOT_PANEL,
]);

/**
 * The brewers of `files`, each with the lenses its inputs name, and the problems of the files: an
 * input from a lens `lenses` lacks, unless that lens is reported as its own file or folder.
 */
function readBrewers(
  files: readonly BreweryFile[],
  lenses: ReadonlyMap<string, Lens>,
  unreported: (lens: string) => boolean,
): { read: { path: string; value: ShelvedBrewer & { name: string } }[]; problems: string[] } {
  const problems: string[] = [];
  const read = readAll(
    files,
    'brewer',
    (text) => {
      const doc = readDoc(text, BrewerFrontmatter);
      if (!doc.valid) return doc;
      const { frontmatter: brewer, body: instructions } = doc;
      if (brewer.output.fields !== undefined && BUILT_IN_OUT_DOCS.has(brewer.output.schema)) {
        return {
          valid: false,
          reason: `the brewer "${brewer.name}" declares output.fields under the out-doc schema "${brewer.output.schema}", which Foedrum reads with fields of its own: use a name Foedrum does not know`,
        };
      }
      const named = new Map<string, Lens>();
      const unknown: string[] = [];
      for (const input of brewer.inputs) {
        for (const lens of inputLensesOf(input.from)) {
          if (!unreported(lens)) continue;
          const found = lenses.get(lens);
          if (found !== undefined) named.set(lens, found);
          else {
            unknown.push(
              `the brewer "${brewer.name}" has the input "${input.name}" from the lens "${lens}", which neither the Brewery's lenses/ nor Foedrum's defaults have`,
            );
          }
        }
      }
      if (unknown.length > 0) return { valid: false, reason: unknown.join('; ') };
      return {
        valid: true,
        value: { name: brewer.name, brewer, instructions, lenses: named },
      };
    },
    problems,
  );
  return { read, problems };
}

/**
 * What makes recipe `name` a stocktake's, or nothing for any other: a `stocktaking` group of
 * Stocktakers, and a writeReport step.
 */
function stocktakeOf(name: string, steps: readonly LoadedStep[]): Pick<Recipe, 'stocktakes'> {
  const grouped = steps.filter(({ line }) => line.group === STOCKTAKING_GROUP);
  // A Stocktaker's step loads only with a lens.
  const stocktakers = grouped.flatMap(({ line, brewer }) =>
    brewer !== undefined && isStocktaker(brewer.brewer)
      ? [{ step: line.id, lens: String(brewer.lens) }]
      : [],
  );
  const reports = steps.some(({ line }) => line.action === 'writeReport');
  return reports && stocktakers.length > 0 && stocktakers.length === grouped.length
    ? { stocktakes: { name, steps: stocktakers } }
    : {};
}

/**
 * Why the report of the stocktake recipe of `order` could not read it: it reads the sceptic's
 * answers in the step `refute`.
 */
function unreportable(order: readonly Step[], refutes: (step: Step) => boolean): string[] {
  return order.some((step) => stepId(step) === REFUTE_STEP && refutes(step))
    ? []
    : [
        `it is a stocktake with no step "${REFUTE_STEP}" whose brewer answers with the out doc schema "${REFUTATION}", where the report reads the sceptic's answers`,
      ];
}

/**
 * The brewer of the step `id`, a Watchman's given the hunters among `steps` that read its fields:
 * its out doc must say yes or no for each, and hold no other field. Any other brewer as it is.
 */
function watching(found: StepBrewer, id: string, steps: readonly LoadedStep[]): StepBrewer {
  if (found.brewer.output.schema !== THREAT_MODEL) return found;
  const hunters = steps.flatMap(({ line, brewer }) => {
    if (line.group === undefined || line.when === undefined) return [];
    const { step, field } = partsOf(line.when);
    const classes = brewer?.classes;
    const hunts = classes === undefined ? {} : { classes };
    return step === id ? [{ field, lens: String(brewer?.lens), ...hunts }] : [];
  });
  const fields = Object.fromEntries(
    hunters.map(({ field }) => [field, { type: 'boolean' as const }]),
  );
  const output = { ...found.brewer.output, fields };
  return { ...found, hunters, brewer: { ...found.brewer, output } };
}

/**
 * The recipes of `files`, or every problem they have; never some of them. What `turnedOff` names
 * loads too, and only the recipes it names are offered to nobody.
 */
export function loadRecipes(
  breweryFiles: BreweryFiles,
  turnedOff: TurnedOff = {},
  roles: Roles = rolesOf(),
): LoadedRecipes {
  const off = new Set(turnedOff.recipes);
  const files = filesInUse(breweryFiles);
  const { lenses, unreported, problems: lensProblems } = readLenses(files.lenses);
  const { read: brewerFiles, problems: brewerProblems } = readBrewers(
    files.brewers,
    lenses,
    unreported,
  );
  const problems = [...lensProblems, ...brewerProblems];
  const brewers = new Map(
    brewerFiles.map(({ value: { name, ...found } }): [string, ShelvedBrewer] => [name, found]),
  );
  // A brewer whose file is there but broken is reported once, as that file.
  const brewerNames = new Set(files.brewers.map(({ path }) => nameOf(path)));
  const shelf: Shelf = { brewers, brewerNames, lenses, unreported };
  // The brewers the recipes' steps name, for doctor.
  const namedBrewers = new Set<string>();
  // The lenses the recipes' lens steps name.
  const stepLenses = new Set<string>();
  const stepLevels: StepLevels[] = [];
  const recipes = new Map<string, Recipe>();
  // By recipe, then step id.
  const stepBrewers = new Map<string, ReadonlyMap<string, StepBrewer>>();
  const stepChecks = new Map<string, ReadonlyMap<string, StepCheck>>();
  const redProofs = new Map<string, { id: string; of: string }>();
  const testFirstRecipes: string[] = [];
  // Each loaded recipe's type, description and guidance, but a guest's, in the order read, with the
  // file it was read from, and the steps that choose a recipe, by recipe: what those steps may offer
  // is known once every recipe loaded.
  const offered = new Map<
    string,
    Omit<RecipeChoice, 'guidance'> & { guidance: RecipeGuidance | undefined; path: string }
  >();
  const choosingSteps = new Map<string, readonly string[]>();
  const verdictRecipes = new Set<string>();
  for (const { path, value } of readAll(
    files.recipes,
    'recipe',
    (text) => readJsonc(text, RecipeFile),
    problems,
  )) {
    const routes = groupRoutes(value);
    const { listed, groups, problems: unlisted } = listSteps(value, shelf);
    const loads = listed.map((entry) =>
      loadStep(entry, entry.index === value.steps.length - 1, shelf, value.guest === true),
    );
    const refusals = loads.flatMap((load) => (Array.isArray(load) ? load : []));
    problems.push(...[...routes, ...unlisted, ...refusals].map((line) => `${path}: ${line}`));
    const steps = loads.filter((load): load is LoadedStep => !Array.isArray(load));
    for (const { brewer } of steps) {
      const reviewed = brewer?.together ?? (brewer?.lens === undefined ? [] : [brewer.lens]);
      for (const name of reviewed) stepLenses.add(name);
    }
    // resolveRecipe needs every brewer the recipe names; a missing one is reported
    // above. The red proofs are checked even when a step did not load, so every problem is named
    // at once.
    const brewerOf = (name: string) => brewers.get(name)?.brewer;
    const order = [...walk(value.steps, ['steps'])].map(({ step }) => step);
    for (const step of order) {
      if (!('brewer' in step)) continue;
      const { model, effort, agent } = step;
      if (model === undefined || effort === undefined) continue;
      stepLevels.push({
        path,
        stepId: stepId(step),
        brewer: step.brewer,
        model,
        effort,
        ...(agent === undefined ? {} : { agent }),
      });
    }
    const named = order.map((step) => stepBrewerName(step));
    for (const name of named) if (name !== undefined) namedBrewers.add(name);
    if (named.some((name) => name !== undefined && brewerOf(name) === undefined)) continue;
    const { testFirst } = resolveRecipe(value, brewerOf);
    const commits = (step: Step): boolean => brewerOfStep(step, shelf)?.produces === 'commits';
    const answers =
      (schema: string) =>
      (step: Step): boolean =>
        brewerOfStep(step, shelf)?.output.schema === schema;
    const surveys = answers(SURVEY);
    const stocktakes = answers(STOCKTAKING);
    // A survey whose guard keeps it to the test map commits no code a red proof would prove.
    const mapOnly = (step: Step): boolean =>
      surveys(step) && brewerOfStep(step, shelf)?.guards.includes('testMapOnly') === true;
    const stocktake = stocktakeOf(value.name, steps);
    const refused = [
      ...(stocktake.stocktakes === undefined ? [] : unreportable(order, answers(REFUTATION))),
      ...misfolded(order, commits, stocktakes, value.guest === true),
      ...ofNothing(order, commits),
      ...(testFirst ? unproven(value, (step) => commits(step) && !mapOnly(step)) : []),
      ...unsurveyed(order, surveys),
      ...unopened(value, order, commits),
      ...unmergedConflicts(value, order, { testFirst }),
      ...chosenTwice(order),
      ...unproposed(order),
      ...(value.laterRoundAfter !== undefined && value.guest !== true
        ? ['"laterRoundAfter" is read only from a guest recipe: set "guest": true or remove it']
        : []),
    ];
    problems.push(...refused.map((line) => `${path}: ${line}`));
    const unloaded = steps.length < listed.length;
    if (unloaded || routes.length + unlisted.length + refused.length > 0) continue;
    const [proof] = proofsOf(order);
    if (proof !== undefined) redProofs.set(value.name, proof);
    if (testFirst) testFirstRecipes.push(value.name);
    const line = lineRecipe(
      value.name,
      value.type,
      steps.map(({ line }) => line),
      { testFirst },
      groups,
      value.concurrency,
    );
    recipes.set(value.name, {
      ...line,
      ...stocktake,
      ...(value.laterRoundAfter === undefined
        ? {}
        : { laterRoundAfterMs: durationMs(value.laterRoundAfter) }),
      ...(value.guest === true ? { guest: true as const } : {}),
    });
    const { name, type, description, guidance } = value;
    // A guest's recipe, which `foedrum pr` chooses, is never a model's choice.
    if (value.guest !== true) offered.set(name, { name, type, description, guidance, path });
    if (steps.some(({ line }) => line.chooses === 'verdict')) verdictRecipes.add(name);
    // A verdict step offers no recipe, and its recipe is one a person may choose to brew.
    const choosing = steps.flatMap(({ line }) =>
      line.chooses === undefined || line.chooses === 'verdict' ? [] : [line.id],
    );
    if (choosing.length > 0) choosingSteps.set(value.name, choosing);
    const { houseYeastTokens } = value;
    const capped = houseYeastTokens === undefined ? {} : { houseYeastTokens };
    const { children: childrenOf } = line;
    const docsAt = steps.findIndex(({ line }) => line.docs === true);
    const docsTakes = steps.slice(docsAt + 1).map(({ line }) => line.id);
    stepBrewers.set(
      value.name,
      new Map(
        steps.flatMap(({ line, brewer }, at) =>
          brewer === undefined
            ? []
            : [
                [
                  line.id,
                  {
                    ...watching(brewer, line.id, steps),
                    childrenOf,
                    ...capped,
                    ...(at <= docsAt ? { docsTakes } : {}),
                  },
                ],
              ],
        ),
      ),
    );
    stepChecks.set(
      value.name,
      new Map(steps.flatMap(({ line, check }) => (check === undefined ? [] : [[line.id, check]]))),
    );
  }
  // Every recipe but those that choose a recipe or accept proposals themselves: what a step that
  // chooses offers, and the names a proposal's recipe is among. Of those, the `brew` ones without a
  // pilot's scope, which is a person's to order: what the recipes input of any other brewer names,
  // such as a plan's for its sub-orders, what a plan's out doc may name, and what a plan lens step
  // judges those by.
  const choices: RecipeChoice[] = [];
  const sources = new Map<string, RecipeSources>();
  const scoping = new Set<string>();
  for (const { path, guidance, ...choice } of offered.values()) {
    if (choosingSteps.has(choice.name) || off.has(choice.name)) continue;
    // A recipe with no brewer, as rack, or one that takes stock, as stocktake, is a person's to
    // start, never a model's choice.
    const brewing = [...(stepBrewers.get(choice.name)?.values() ?? [])];
    if (
      brewing.length === 0 ||
      brewing.some(({ brewer }) => brewer.output.schema === STOCKTAKING)
    ) {
      continue;
    }
    if (brewing.some(({ brewer }) => brewer.output.schema === PILOT_SCOPE))
      scoping.add(choice.name);
    const steps = stepLevels.filter((step) => step.path === path);
    sources.set(choice.name, {
      recipe: sourced(path, choice.name),
      brewers: [
        ...new Set(
          brewerFiles
            .filter(({ value }) => steps.some(({ brewer }) => brewer === value.name))
            .map((file) => sourced(file.path, file.value.name)),
        ),
      ],
      lenses: [
        ...new Set(
          brewing.flatMap(({ lenses: read }) =>
            [...new Map(read).values()].map((lens) => sourced(lens.path, lens.name)),
          ),
        ),
      ],
    });
    // Every recipe offered says when to choose it: a model choosing it reads that.
    if (guidance === undefined) problems.push(`${path}: ${unguidedLine(choice.name)}`);
    else choices.push({ ...choice, guidance });
  }
  if (problems.length > 0) return { valid: false, problems };
  const offering = [...recipes].filter(([name]) => !off.has(name));
  const named = (has: (recipe: Recipe) => boolean): string[] =>
    offering.filter(([, recipe]) => has(recipe)).map(([name]) => name);
  const building = choices.filter(({ name, type }) => type === 'brew' && !scoping.has(name));
  const verdicts = choices.map(({ name }) => name).filter((name) => verdictRecipes.has(name));
  for (const [recipe, steps] of stepBrewers) {
    const chooses = choosingSteps.get(recipe) ?? [];
    const planLenses = [...steps.values()].flatMap(({ lens, together = [], lenses: read }) => {
      const names = together.length > 0 ? together : lens === undefined ? [] : [lens];
      return names
        .filter((name) => name.startsWith('plan/'))
        .flatMap((name) => read?.get(name) ?? []);
    });
    const given = [...steps].map(([id, found]): [string, StepBrewer] => {
      if (chooses.includes(id)) return [id, { ...found, choices, sources, verdicts }];
      const names = found.brewer.inputs.some(({ from }) => from === 'recipes');
      // A panel's orders name a recipe as a plan's sub-orders do.
      const plans = ORDER_SCHEMAS.includes(found.brewer.output.schema);
      const reviewed = plans && planLenses.length > 0 ? { planLenses } : {};
      return names || plans || reviewsAPlan(found)
        ? [id, { ...found, ...reviewed, choices: building, sources }]
        : [id, found];
    });
    stepBrewers.set(recipe, new Map(given));
  }
  // What a step's attempt records the files of: those its session is given the texts of.
  const stepFiles = (recipe: string, id: string): StepRead | undefined => {
    const found = stepBrewers.get(recipe)?.get(id);
    if (found === undefined) return undefined;
    // A loaded step's recipe and brewer files were read, each under its own name, so there is one.
    const readOf = (of: readonly BreweryFile[], name: string): ReadFile => {
      const [file] = of.flatMap((each) =>
        'text' in each && nameOf(each.path) === name
          ? [{ name, path: each.path, text: each.text }]
          : [],
      ) as [ReadFile];
      return file;
    };
    const { inputs, name } = found.brewer;
    const planned = inputs.some(({ from }) => from === 'plan-lenses') ? found.planLenses : [];
    const named = new Set([
      ...inputs.flatMap(({ from }) => inputLensesOf(from)),
      ...(planned ?? []).map((lens) => lens.name),
    ]);
    return {
      recipe: readOf(files.recipes, recipe),
      brewer: readOf(files.brewers, name),
      lenses: [...lenses.values()].filter((lens) => named.has(lens.name)),
    };
  };
  return {
    valid: true,
    defaults: defaultsInUse(breweryFiles),
    catalog: {
      brewers: brewerFiles.map(({ path, value }) => ({ ...value, path })),
      lenses: [...lenses.values()],
      named: {
        brewers: namedBrewers,
        lenses: new Set([
          ...[...brewers]
            .filter(([name]) => namedBrewers.has(name))
            .flatMap(([, { lenses: named }]) => [...(named?.keys() ?? [])]),
          ...stepLenses,
        ]),
        reviewLenses: stepLenses,
      },
      stepLevels,
    },
    recipes: {
      find: (name) => recipes.get(name),
      turnedOff: (name) => (off.has(name) ? turnedOffReason(name) : undefined),
      stepFiles,
    },
    recipeNames: [...recipes.keys()],
    testFirst: testFirstRecipes,
    duties: { cleanup: named(cleansUp), learning: named(learns) },
    turnedOffProblems: turnedOffProblems(
      turnedOff,
      { recipes: stepBrewers, brewers, lenses },
      roles,
    ),
    brewers: {
      find: (recipe, id) => stepBrewers.get(recipe)?.get(id),
      has: (recipe, id) => recipes.get(recipe)?.has(id) ?? false,
      lens: (name) => lenses.get(name),
      building: () => ({ choices: building, sources }),
    },
    checks: {
      find: (recipe, id) => stepChecks.get(recipe)?.get(id)?.checks,
      any: () => [...stepChecks.values()].some((steps) => steps.size > 0),
      proves: (recipe, id) => stepChecks.get(recipe)?.get(id)?.of,
      redProof: (recipe) => redProofs.get(recipe),
      surveys: (recipe, id) => stepChecks.get(recipe)?.get(id)?.surveys,
      measures: (recipe, id) => stepChecks.get(recipe)?.get(id)?.measures === true,
      runsSystem: (recipe, id) => stepChecks.get(recipe)?.get(id)?.runsSystem === true,
      surveyCheck: (recipe) => {
        const found = [...(stepChecks.get(recipe) ?? [])].find(([, check]) => check.surveys);
        return found?.[1].surveys === undefined
          ? undefined
          : { id: found[0], of: found[1].surveys.of };
      },
    },
  };
}

/** The one line doctor and a refused command give for `problems`. */
export function invalidRecipes(problems: readonly string[]): string {
  return `${INVALID_RECIPES}: ${problems.join('; ')}`;
}

/**
 * Why foedrum.jsonc's `defaultRecipe` cannot be the recipe `foedrum brew` runs for an issue with
 * no recipe label, as doctor's problem, or undefined: it names no recipe of the
 * Brewery, or one that is not of type `mash`, which would build an issue nobody chose a recipe
 * for. Left out, the default is mash-in, whose type and choices brew checks when it runs, since a
 * Brewery whose own mash-in builds may still serve labelled issues.
 */
export function defaultRecipeProblem(
  defaultRecipe: string | undefined,
  recipes: Recipes,
): { what: string; fix: string } | undefined {
  if (defaultRecipe === undefined) return undefined;
  const fix = `name a recipe of type mash, or leave it out for ${MASH_IN}`;
  const named = `foedrum.jsonc's defaultRecipe names ${defaultRecipe}`;
  const found = recipes.find(defaultRecipe);
  if (found === undefined) return { what: `${named}, which is no recipe of this Brewery`, fix };
  return found.type === 'mash' ? undefined : { what: `${named}, of type ${found.type}`, fix };
}

/**
 * Why each role setting foedrum.jsonc writes down, other than `defaultRecipe`, names something that
 * cannot fill it, as doctor's problems. A setting left out is not checked, so a Brewery that
 * replaced a default it never uses still serves.
 */
export function roleProblems(
  settings: RoleSettings,
  { recipes, checks, catalog }: Extract<LoadedRecipes, { valid: true }>,
): { what: string; fix: string }[] {
  // A recipe Foedrum brews to build something: never a guest's, which reviews a pull request.
  const builds = (name: string, has: (stepId: string, recipe: Recipe) => boolean): boolean => {
    const recipe = recipes.find(name);
    if (recipe === undefined || recipe.type !== 'brew' || recipe.guest === true) return false;
    return recipe.steps.some((stepId) => has(stepId, recipe));
  };
  const roles = [
    {
      setting: 'pullRequestRecipe',
      fills: (name: string) => recipes.find(name)?.guest === true,
      unfit: 'no guest recipe',
      wanted: 'a recipe with "guest": true',
    },
    {
      setting: 'barkeeperRecipe',
      fills: (name: string) =>
        builds(name, (stepId, recipe) => recipe.action(stepId) === 'openPullRequest'),
      unfit: "no recipe of type brew that opens a pull request and is no guest's",
      wanted: 'such a recipe',
    },
    {
      setting: 'evaluationRecipe',
      fills: (name: string) => builds(name, (stepId) => checks.measures?.(name, stepId) === true),
      unfit: "no recipe of type brew with a measureText check that is no guest's",
      wanted: 'such a recipe',
    },
    {
      setting: 'sanitizerBrewer',
      fills: (name: string) =>
        catalog.brewers.find((brewer) => brewer.name === name)?.brewer.output.schema === SANITIZED,
      unfit: `no brewer whose output.schema is ${SANITIZED}`,
      wanted: 'such a brewer',
    },
  ] as const;
  const left = rolesOf();
  return roles.flatMap(({ setting, fills, unfit, wanted }) => {
    const name = settings[setting];
    if (name === undefined || fills(name)) return [];
    const what = `foedrum.jsonc's ${setting} names ${name}, which is ${unfit}`;
    return [{ what, fix: `name ${wanted}, or leave it out for ${left[setting]}` }];
  });
}
