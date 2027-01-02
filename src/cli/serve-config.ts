// What `foedrum serve` needs to know, the pure core: from the text of the Brewery's files, this
// machine's environment and doctor's diagnosis, either everything serve sets up or one line per
// problem. serve.ts runs it; main.ts reads the files. The rules are
// docs/design/recipes/configuration.md's.

import { join } from 'node:path';
import { isolationOf, programOf } from '../brewers/agents.ts';
import { hasOwnLogin } from '../brewers/claude/kind.ts';
import type { RepositorySetup } from '../checks/check-runner.ts';
import { commandLine, type RepositoryChecks } from '../checks/gravity.ts';
import { breweryMapPath } from '../checks/test-map.ts';
import { brewerBaseEnv, type Env } from '../engine/brewer-env.ts';
import { type IntakeRepository, intakeRepositories } from '../engine/intake.ts';
import { DEFAULT_OPEN_ORDERS } from '../engine/limits.ts';
import { type ProjectReads, projectReads, projectShelf } from '../engine/project-shelf.ts';
import {
  type BrewerOnStep,
  type BreweryFile,
  type BreweryFiles,
  defaultRecipeProblem,
  invalidRecipes,
  loadRecipes,
  roleProblems,
  type StepBrewer,
  type StepBrewers,
  type StepChecks,
  type StepLevels,
} from '../engine/recipe-files.ts';
import type { Asked, RecipeDuties, Recipes } from '../engine/recipes.ts';
import { rolesOf } from '../engine/roles.ts';
import { missingSchedules, scheduleOrderProblems } from '../engine/schedules.ts';
import type { Shelf } from '../engine/shelf.ts';
import { stepAgentProblems } from '../engine/step-agents.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { checksRunUnsandboxed } from '../platform/check-sandbox.ts';
import {
  BreweryConfig,
  DEFAULT_SUB_ORDER_LINES,
  DEFAULT_SUB_ORDER_MOST_LINES,
  githubHostOf,
  type RepositorySource,
  type Schedule,
  type SystemRun,
  type TestReportConfig,
} from '../schemas/brewery-config.ts';
import { LocalConfig } from '../schemas/local-config.ts';
import {
  type Agent,
  type Agents,
  agentOf,
  backupProblems,
  chainOf,
  DEFAULT_AGENT,
  type Effort,
  type ModelLevel,
  ModelsConfig,
  tastedKey,
  undefinedAgent,
} from '../schemas/models.ts';
import { durationMs } from '../schemas/primitives.ts';
import { readJsonc } from '../schemas/read.ts';
import { brewerForcedEnv } from '../schemas/runner-env.ts';
import type { z } from '../schemas/zod.ts';
import { managedClonePath, repoFolder, stateWorktreePath } from '../workspace/attempt-worktrees.ts';
import type { Diagnosis, DoctorFacts } from './doctor.ts';
import { type AgentChecks, agentChecks } from './doctor-agent.ts';
import type { QuietHours } from './notify.ts';

export { undefinedAgent };

/** What serve reads before it touches anything. */
export interface ServeInputs {
  /** The Brewery's checkout, where serve runs. */
  root: string;
  home: string;
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  /** The files' text; undefined for a file that is not there. */
  files: {
    /** foedrum.jsonc */
    config: string | undefined;
    /** .foedrum/local.jsonc */
    local: string | undefined;
    /** models.jsonc, which merges over Foedrum's own */
    models: string | undefined;
    brewery: BreweryFiles;
    /** The Brewery's house-yeast rule files (`readHouseYeast`). */
    houseYeast?: readonly BreweryFile[];
    /** The Brewery's test maps, `test-maps/<owner>/<name>.jsonc` (`readTestMaps`). */
    testMaps?: readonly BreweryFile[];
  };
  diagnosis: Pick<Diagnosis, 'tools' | 'isolation' | 'sandboxedMachine' | 'problems'>;
  /** What was read of each repository's own files, kept by the serve whose setups these are. */
  projects?: ProjectReads;
  /** The machine's facts, for what the agent in use can serve; left out, none is asked. */
  facts?: DoctorFacts;
}

/** A target repository the attempts write in. */
export interface ServeRepository {
  repo: string;
  /** Its alias, which names its checkout in a Brewery order's folder. */
  alias?: string;
  source: RepositorySource;
  /** The revision new attempt worktrees start at: `origin/<base>`. */
  base: string;
  /** The user's clone: the worktrees' for `local`, the objects to borrow for `managed`. */
  clone?: string;
  /** Its toolchain rules. */
  tools: readonly string[];
  /** The command behind each of its checks, or null where it has none. */
  checks: RepositoryChecks;
  /**
   * The name of the step of its CI jobs that runs its tests: a failed job whose first failed step
   * comes before it never ran the tests.
   */
  ciTestStep?: string;
  /** Where its test check writes its structured report, read for a test map's freshness. */
  testReport?: TestReportConfig;
  /** What runs before a brewer attempt and a check step's checks, with the network. */
  setup?: RepositorySetup;
  /** What runs in a worktree of it after the accepted learnings are written to it. */
  afterRules?: RepositorySetup;
  /** What the system run of a proven Dependabot bump of it is; none runs the default. */
  systemRun?: SystemRun;
  /** Where its own house-yeast rules are kept; default in the repository. */
  houseYeast?: 'repo' | 'brewery';
  /**
   * The Brewery's test map of it, for a repository whose map the Brewery keeps: its text, none
   * when the Brewery has none; without it, the map is the repository's own.
   */
  testMap?: { text?: string };
  /** The path globs a batch's pull request names when its change touches them. */
  sensitivePaths?: readonly string[];
  /** Whether serve orders a proven Dependabot bump of it by itself; default true. */
  orderDependabot?: boolean;
  /** What it is for, in a line, which the system map shows the planners. */
  description?: string;
  /** Set when its own recipes, brewers and lenses do not count for its new orders. */
  projectFiles?: false;
}

/**
 * The Brewery's test map of `repo`: its text, or none when the Brewery has none; a file
 * that cannot be read is a problem.
 */
const breweryTestMap = (
  files: readonly BreweryFile[],
  repo: string,
  problems: string[],
): { text?: string } => {
  const path = breweryMapPath(repo);
  // The file, or the folder above it that could not be listed, named by its own path.
  const folders = ['test-maps', path.slice(0, path.lastIndexOf('/'))];
  const file =
    files.find((found) => found.path.toLowerCase() === path) ??
    files.find((found) => 'unreadable' in found && folders.includes(found.path.toLowerCase()));
  if (file === undefined) return {};
  if ('unreadable' in file) {
    problems.push(`${file.path}: the test map of ${repo} cannot be read: ${file.unreadable}`);
    return {};
  }
  return { text: file.text };
};

/** What the intake in serve's loop orders, and how often it polls. */
export interface ServeIntake {
  /**
   * The Brewery's `users`: a Brewery issue one of them opened is ordered, and a target issue whose
   * intake labels one of them added last is claimed.
   */
  users: readonly string[];
  /** How many batches may be Ordered or Brewing at once: `concurrency`. */
  capacity: number;
  /** How many orders may be open at once: `openOrders`. */
  openOrders: number;
  pollEveryMs: number;
  /** The target repositories with an intake filter, in the order foedrum.jsonc names them. */
  repositories: readonly IntakeRepository[];
}

/** A sanitizer brewer's file and where it is from: a repository's own file has its path in `.foedrum/`. */
export type SanitizerBrewer = NonNullable<ReturnType<Shelf['brewer']>>;

export interface ServeSetup {
  /** The files the setup was made from, as they were read. */
  files: ServeInputs['files'];
  /**
   * `serveSetup` of `files` with the machine's facts of this setup: a function, so the environment
   * stays no part of the setup.
   */
  again: (files: ServeInputs['files']) => ServeSetupResult;
  /** The Brewery's owner/name, as foedrum.jsonc spells it. */
  brewery: string;
  intake: ServeIntake;
  workRoot: string;
  /** The event store: `.foedrum/index.db` in the checkout. */
  store: string;
  /** The state branch's worktree: `<workRoot>/state`. */
  stateWorktree: string;
  repositories: readonly ServeRepository[];
  /**
   * The name of the agent a brewer step that names none runs on, and the reviews, small fixes and
   * the sanitizer: `agent` of foedrum.jsonc.
   */
  agent: string;
  /** That agent as models.jsonc defines it. */
  models: Agent;
  /** Every agent of models.jsonc by name: a step's attempts run on the one it names. */
  agents: Agents;
  recipes: Recipes;
  /** What `foedrum brew` runs for an issue with no recipe label: foedrum.jsonc's, else mash-in. */
  defaultRecipe: string;
  /** The recipe a claimed pull request is brewed with: foedrum.jsonc's, else guest-tasting. */
  pullRequestRecipe: string;
  /** The recipe of an order to evaluate a text change: foedrum.jsonc's, else split-batch. */
  evaluationRecipe: string;
  /** The schedules entries the Brewery's cleanup and learning recipes lack, which stop nothing. */
  unscheduled: readonly { what: string; fix: string }[];
  /** Whether a Hop scout may look outside questions up on the web: foedrum.jsonc's, else yes. */
  webAccess: boolean;
  brewers: StepBrewers;
  /**
   * The sanitizer brewer that cleans the text of a claimed issue: the Brewery's own file
   * or Foedrum's default, which no recipe names; absent when the Brewery's files hold none.
   */
  sanitizer?: SanitizerBrewer;
  /**
   * The sanitizer brewer of the claimed issues of the repository and commit `asked` names, which
   * is the repository's own file when it has one at that commit.
   */
  sanitizerAt?: (asked: Asked) => SanitizerBrewer | undefined;
  /** The files read of each repository, which the setups of one serve share. */
  projects?: ProjectReads;
  /** The Brewery's house-yeast rule files, for the brewers that ask for them. */
  houseYeast?: readonly BreweryFile[];
  /** The checks of the recipes' check steps. */
  checks: StepChecks;
  /** The host gh reaches GitHub on, with its own login. */
  github: { hostname: string };
  /** What serve's start says of the agent: a login not checked and what its attempts remember. */
  agentNotes?: readonly string[];
  /** Where claude is, as doctor found it. */
  claude: string;
  /** Whether the brewers run at the sandboxed level, which the agent in use says. */
  sandbox: boolean;
  /**
   * The machine's own level for the check step of a claimed pull request, named where `sandbox`
   * differs from it.
   */
  checksSandbox?: boolean;
  /** Whether check steps run without an OS sandbox: on native Windows only. */
  unsandboxedChecks: boolean;
  /** The brewers' base environment and the runner's forced variables. */
  brewerEnv: { base: Env; forced: Env };
  /** Whether the machine is kept awake while an attempt runs. */
  keepAwake: boolean;
  /**
   * What tells the engineer that something waits: this machine's command line for its platform,
   * and its quiet hours; absent when .foedrum/local.jsonc names no command.
   */
  notify?: { command: string; quietHours?: QuietHours };
  /** How many check steps may run at once across the Brewery; no cap without it. */
  checkConcurrency?: number;
  /** Whether the Barkeeper, or an assistant session, decides when a pull request is ready. */
  barkeeperDecidesReady?: boolean;
  /** How many review sessions and small fixes may run at once; they take no brewing slot. */
  reviewConcurrency?: number;
  /** The level and effort foedrum.jsonc names for a review. */
  review?: BreweryConfig['review'];
  /** The changed lines a small fix may have. */
  fixLines?: number;
  /**
   * The brewer a small fix names, of the Brewery or a default, never of a repository, at the level
   * and effort of its first step in the recipes on the Brewery's agent.
   */
  fixBrewer: (name: string) => Pick<StepBrewer, 'brewer' | 'instructions'> | undefined;
  /** How many distinct batches must cite a proposal of a learning list before a person sees it. */
  lessonRepeats: number;
  /** The changed lines a plan aims each sub-order at, which plans and their sizing lens read. */
  subOrderLines: number;
  /** The most changed lines a sub-order holds, at least `subOrderLines`; an order under it stays whole. */
  subOrderMostLines: number;
  /** The Brewery issues serve opens when they are due: `schedules` of foedrum.jsonc. */
  schedules: readonly Schedule[];
}

/** The repository of `setup` called `repo`, however it is cased. */
export const repositoryIn = (
  { repositories }: Pick<ServeSetup, 'repositories'>,
  repo: string,
): ServeRepository | undefined => repositories.find((each) => sameRepo(each.repo, repo));

/** The Brewery's event store: `.foedrum/index.db` in its root. */
export const storePath = (root: string): string => join(root, '.foedrum', 'index.db');

/** The recipes the step `stepId` of `recipe` offers a person to choose from. */
export const offered = (
  setup: Pick<ServeSetup, 'brewers'>,
  recipe: string,
  stepId: string,
  asked?: Asked,
) => setup.brewers.find(recipe, stepId, asked)?.choices ?? [];

/**
 * Why the Brewery's default recipe cannot brew an issue with no recipe label, or undefined: the
 * Brewery has no recipe of its name, one that builds (a left-out default, whose mash-in the Brewery
 * replaced, which no configuration check sees), or its first step asks which recipe brews the
 * issue and has fewer than the two options a question needs. The rules are
 * docs/design/intake/routing.md's.
 */
export const defaultRefusal = (setup: ServeSetup, asked: Asked): string | undefined => {
  const name = setup.defaultRecipe;
  const recipe = setup.recipes.find(name, asked);
  if (recipe === undefined) return `the Brewery has no recipe ${name} to brew it with by default`;
  if (recipe.type !== 'mash')
    return `the Brewery's default recipe ${name} is of type ${recipe.type}`;
  if (!recipe.choosesRecipe(recipe.firstStep)) return undefined;
  const choices = offered(setup, name, recipe.firstStep, asked);
  if (choices.length >= 2) return undefined;
  const [only] = choices;
  return only === undefined
    ? `the Brewery's default recipe ${name} has no recipe to offer`
    : `the Brewery's default recipe ${name} has one recipe to offer, ${only.name}`;
};

export type ServeSetupResult =
  { kind: 'ready'; setup: ServeSetup } | { kind: 'refused'; problems: string[] };

/** What recipes that did not load need of the schedules: nothing, their problems are said. */
const NO_DUTIES: RecipeDuties = { cleanup: [], learning: [] };

const DEFAULT_API = 'https://api.github.com';
const DEFAULT_BASE = 'main';
export const DEFAULT_CONCURRENCY = 1;
/** How many reviews run at once when `reviewConcurrency` sets no other number. */
export const DEFAULT_REVIEWS = 2;
export const DEFAULT_LESSON_REPEATS = 2;
const DEFAULT_POLL = '60s';

/** A reason's lines joined with spaces, as doctor prints it; `oneLine` escapes them. */
export const joinedLines = (reason: string): string =>
  reason
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' ');

/** `text` read against `schema`, or undefined with the problem added; also when it is missing. */
const read = <T>(
  file: string,
  text: string | undefined,
  schema: z.ZodType<T>,
  missing: string | undefined,
  problems: string[],
): T | undefined => {
  if (text === undefined) {
    if (missing !== undefined) problems.push(`${file}: ${missing}`);
    return undefined;
  }
  const result = readJsonc(text, schema);
  if (result.valid) return result.value;
  problems.push(`${file}: ${joinedLines(result.reason)}`);
  return undefined;
};

/** `own` over `base` entry by entry: its settings, models and efforts, and its tasted combinations. */
const mergedAgent = (base: Agent, own: Agent | undefined): Agent => {
  if (own === undefined) return base;
  const settings = own.settings ?? base.settings;
  const backup = own.backup ?? base.backup;
  return {
    kind: own.kind,
    ...(settings === undefined ? {} : { settings }),
    ...(backup === undefined ? {} : { backup }),
    models: { ...base.models, ...own.models },
    efforts: { ...base.efforts, ...own.efforts },
    // A Brewery's entry takes the place of the default of its combination.
    tasted: [
      ...new Map(
        [...base.tasted, ...own.tasted].map((entry) => [tastedKey(entry), entry]),
      ).values(),
    ],
  };
};

/**
 * The agents a step can resolve: each of Foedrum's default agents with the Brewery's of the same
 * name over it, entry by entry, and the Brewery's own others whole. Undefined, with the problems
 * added, when a file does not pass.
 */
export const mergedModels = (
  own: string | undefined,
  defaults: BreweryFile | undefined,
  problems: string[],
): Agents | undefined => {
  // A default that does not load is Foedrum's defect, named by its defaults/ path.
  const readDefaults = (): ModelsConfig | undefined => {
    if (defaults === undefined) return {};
    if ('text' in defaults) {
      return read(defaults.path, defaults.text, ModelsConfig, undefined, problems);
    }
    problems.push(`${defaults.path}: ${defaults.unreadable}`);
    return undefined;
  };
  const fromDefaults = readDefaults();
  const fromBrewery =
    own === undefined ? {} : read('models.jsonc', own, ModelsConfig, undefined, problems);
  if (fromDefaults === undefined || fromBrewery === undefined) return undefined;
  const agentsIn = (config: ModelsConfig): Agents =>
    Object.fromEntries(
      Object.entries(config).filter((entry): entry is [string, Agent] => entry[0] !== '$schema'),
    );
  const mine = agentsIn(fromBrewery);
  const merged = Object.entries(agentsIn(fromDefaults)).map(
    ([name, base]) => [name, mergedAgent(base, agentOf(mine, name))] as const,
  );
  return { ...mine, ...Object.fromEntries(merged) };
};

/** What a command that needs the Brewery's name says when foedrum.jsonc has none. */
export const NAME_THE_BREWERY = 'foedrum.jsonc: name the Brewery with "brewery": "<owner>/<name>"';

/** The host gh reaches GitHub on, with its own login, for `config`'s `githubApi`. */
export const githubHostname = (config: BreweryConfig): string =>
  githubHostOf(config.githubApi ?? DEFAULT_API) ?? 'github.com';

/**
 * foedrum.jsonc's text read against its schema, for a command of the checkout `root`; throws with
 * one line when the file is missing or does not pass.
 */
export const readBreweryConfig = (text: string | undefined, root: string): BreweryConfig => {
  const problems: string[] = [];
  const config = read('foedrum.jsonc', text, BreweryConfig, `not found in ${root}`, problems);
  if (config === undefined) throw new Error(problems.join(' '));
  return config;
};

/** The user's clone of `repo` that .foedrum/local.jsonc names. */
const userClone = (local: LocalConfig, repo: string): string | undefined =>
  Object.entries(local.clones).find(([name]) => sameRepo(name, repo))?.[1];

const workRootOf = (local: LocalConfig | undefined, home: string, brewery: string): string =>
  local?.workRoot ?? join(home, '.foedrum', repoFolder(brewery));

/**
 * The clone `repo`'s attempt worktrees are added to, from the text of foedrum.jsonc and
 * .foedrum/local.jsonc: the user's for `source: local`, the managed one in the work root
 * otherwise. Undefined when the files do not name it or do not read.
 */
export const attemptClone = (
  files: { config: string | undefined; local: string | undefined },
  home: string,
  repo: string,
): string | undefined => {
  const problems: string[] = [];
  const config = read('foedrum.jsonc', files.config, BreweryConfig, undefined, problems);
  const local = read('.foedrum/local.jsonc', files.local ?? '{}', LocalConfig, undefined, problems);
  if (config === undefined || local === undefined) return undefined;
  const repository = Object.entries(config.repositories).find(([name]) => sameRepo(name, repo));
  if (repository === undefined) return undefined;
  if ((repository[1].source ?? 'local') === 'local') return userClone(local, repo);
  if (config.brewery === undefined) return undefined;
  return managedClonePath(workRootOf(local, home, config.brewery), repo);
};

/** The branch a repository's `origin/<branch>` base names. */
export const branchOf = (base: string): string => base.slice(base.indexOf('/') + 1);

/** The ref of a repository's base in a clone of it. */
export const baseRef = ({ base }: { base?: string | undefined }): string =>
  `refs/remotes/origin/${base ?? DEFAULT_BASE}`;

/**
 * The ref of `repo`'s base in the clone its attempt worktrees are added to, from the text of
 * foedrum.jsonc. Undefined when the file does not name the repository or does not read.
 */
export const attemptBase = (text: string | undefined, repo: string): string | undefined => {
  const config = read('foedrum.jsonc', text, BreweryConfig, undefined, []);
  const named = Object.entries(config?.repositories ?? {}).find(([name]) => sameRepo(name, repo));
  return named && baseRef(named[1]);
};

/**
 * The Brewery's work root, from the text of foedrum.jsonc and .foedrum/local.jsonc; undefined when
 * they do not read.
 */
export const workRootOfFiles = (
  files: { config: string | undefined; local: string | undefined },
  home: string,
): string | undefined => {
  const problems: string[] = [];
  const config = read('foedrum.jsonc', files.config, BreweryConfig, undefined, problems);
  const local = read('.foedrum/local.jsonc', files.local ?? '{}', LocalConfig, undefined, problems);
  if (config?.brewery === undefined || local === undefined) return undefined;
  return workRootOf(local, home, config.brewery);
};

/**
 * The state branch's worktree, `<workRoot>/state`, from the text of foedrum.jsonc and
 * .foedrum/local.jsonc; undefined when they do not read.
 */
export const stateWorktreeOf = (
  files: { config: string | undefined; local: string | undefined },
  home: string,
): string | undefined => {
  const workRoot = workRootOfFiles(files, home);
  return workRoot === undefined ? undefined : stateWorktreePath(workRoot);
};

/**
 * What the session of `foedrum barkeeper` runs as: what foedrum.jsonc's `barkeeper` key names, and
 * the defaults for what it leaves out.
 */
export const barkeeperChoice = ({ agent, barkeeper }: BreweryConfig) => ({
  agent: barkeeper?.agent ?? agent ?? DEFAULT_AGENT,
  brewer: {
    name: 'barkeeper',
    model: barkeeper?.model ?? 'strong',
    effort: barkeeper?.effort ?? 'moderate',
  } as const,
});

/** The model the Barkeeper's session runs on with an agent; none where it lacks the level or the effort. */
export const barkeeperModel =
  ({ model, effort }: Pick<BrewerOnStep, 'model' | 'effort'>) =>
  ({ models, efforts }: Agent): string | undefined =>
    efforts[effort] === undefined ? undefined : models[model];

/**
 * The model levels in use on the agent `agent`: those of the recipes' brewer steps, the review's
 * when foedrum.jsonc names one and this is the Brewery's agent, and the Barkeeper's when its
 * session runs on that agent.
 */
export const levelsInUse = (
  stepLevels: readonly ModelLevel[],
  config: BreweryConfig | undefined,
  agent: string,
): ModelLevel[] => {
  if (config === undefined) return [...stepLevels];
  const reviewed = (config.agent ?? DEFAULT_AGENT) === agent ? config.review?.model : undefined;
  const levels = reviewed === undefined ? [...stepLevels] : [...stepLevels, reviewed];
  if (barkeeperTurnedOff(config)) return levels;
  const barkeeper = barkeeperChoice(config);
  return barkeeper.agent === agent ? [...levels, barkeeper.brewer.model] : levels;
};

/** The agents a Brewery asks for by name: its own, and each a brewer step names. */
const askedFor = (breweryAgent: string, steps: readonly Pick<StepLevels, 'agent'>[]): string[] => [
  ...new Set([breweryAgent, ...steps.flatMap(({ agent }) => agent ?? [])]),
];

/** The agents in use that models.jsonc defines: those asked for, and the backups behind each. */
export const agentsInUse = (
  agents: Agents,
  breweryAgent: string,
  steps: readonly Pick<StepLevels, 'agent'>[],
): { name: string; agent: Agent }[] =>
  [...new Set(askedFor(breweryAgent, steps).flatMap((name) => chainOf(agents, name)))].flatMap(
    (name) => {
      const agent = agentOf(agents, name);
      return agent === undefined ? [] : [{ name, agent }];
    },
  );

/** What doctor and serve's start say of each agent in use, over the levels it runs. */
export const checksOfAgents = (
  inUse: readonly { name: string; agent: Agent }[],
  breweryAgent: string,
  steps: readonly Pick<StepLevels, 'model' | 'agent'>[],
  config: BreweryConfig | undefined,
  facts: DoctorFacts,
): AgentChecks | undefined => {
  const byName = Object.fromEntries(inUse.map(({ name, agent }) => [name, agent]));
  const chains = askedFor(breweryAgent, steps).map((name) => chainOf(byName, name));
  const checked = inUse.flatMap(({ name, agent }) => {
    // A backup runs the levels of each step whose chain holds it.
    const levels = steps
      .filter((step) => chainOf(byName, step.agent ?? breweryAgent).includes(name))
      .map(({ model }) => model);
    // The program's own login, asked for one agent, says nothing of an agent that logs in itself.
    const { login: _, logins: __, ...noLogin } = facts;
    const made = agentChecks(
      name,
      agent,
      levelsInUse(levels, config, name),
      hasOwnLogin(agent.settings) ? noLogin : facts,
      levels,
    );
    return made === undefined ? [] : [{ name, ...made }];
  });
  // What a person must fix stops a start only where no agent of a chain is free of such a problem.
  const broken = new Set(
    checked.flatMap(({ name, problems }) =>
      problems.some(({ required }) => required) ? [name] : [],
    ),
  );
  const stops = new Set(chains.filter((chain) => chain.every((name) => broken.has(name))).flat());
  const passed = checked.flatMap(({ name, problems }) =>
    stops.has(name) ? [] : problems.filter(({ required }) => required),
  );
  return checked.length === 0
    ? undefined
    : {
        problems: checked.flatMap(({ name, problems }) =>
          stops.has(name) ? problems : problems.map((each) => ({ ...each, required: false })),
        ),
        lines: checked.flatMap(({ lines }) => lines),
        startNotes: [
          ...passed.map(({ what, fix }) => `${what}: ${fix}`),
          ...checked.flatMap(({ startNotes }) => startNotes),
        ],
      };
};

/** Whether the Brewery turns the Barkeeper off, so that its session never opens. */
export const barkeeperTurnedOff = ({ turnedOff }: BreweryConfig): boolean =>
  turnedOff?.brewers?.includes('barkeeper') === true;

// One line for each of the level and effort the `key` of foedrum.jsonc runs at that `name`, an
// agent it runs on, does not have.
const keyProblems = (
  key: 'barkeeper' | 'review',
  name: string,
  agent: Agent,
  { model, effort }: { model?: ModelLevel | undefined; effort?: Effort | undefined },
  problems: string[],
): void => {
  const which = `foedrum.jsonc: ${key}: the agent "${name}" in models.jsonc has no`;
  if (model !== undefined && !Object.hasOwn(agent.models, model)) {
    problems.push(`${which} model for the level "${model}"`);
  }
  if (effort !== undefined && !Object.hasOwn(agent.efforts, effort)) {
    problems.push(`${which} effort for the effort "${effort}"`);
  }
};

// `breweryAgent` is the agent foedrum.jsonc names, whose absence is already a line of its own.
const barkeeperProblems = (
  config: BreweryConfig,
  agents: Agents,
  breweryAgent: string,
  problems: string[],
): void => {
  const { agent: name, brewer } = barkeeperChoice(config);
  const agent = agentOf(agents, name);
  if (agent === undefined) {
    if (name !== breweryAgent) problems.push(`foedrum.jsonc: ${undefinedAgent(agents, name)}`);
    return;
  }
  keyProblems('barkeeper', name, agent, brewer, problems);
};

/**
 * The Brewery-file checks serve, brew and resume refuse by and `foedrum doctor` reports, with the
 * same line, added to `problems` all at once: models.jsonc, what foedrum.jsonc must
 * name, the default recipe, what it turns off, each step's agent, level and effort and its
 * `barkeeper` and `review` keys. `config` is foedrum.jsonc as it was read, undefined when it did
 * not pass, which is its reader's problem to say. Returns the agent foedrum.jsonc names with its
 * name, and every agent; undefined when a models file did not pass or none defines that agent.
 */
export const breweryFileProblems = (
  config: BreweryConfig | undefined,
  files: Pick<ServeInputs['files'], 'models' | 'brewery'>,
  loaded: ReturnType<typeof loadRecipes>,
  problems: string[],
): { name: string; agent: Agent; agents: Agents } | undefined => {
  const agents = mergedModels(files.models, files.brewery.defaults?.models, problems);
  const name = config?.agent ?? DEFAULT_AGENT;
  const agent = agents === undefined ? undefined : agentOf(agents, name);
  if (config !== undefined && agents !== undefined && agent === undefined) {
    problems.push(`foedrum.jsonc: ${undefinedAgent(agents, name)}`);
  }
  if (config !== undefined && Object.keys(config.repositories).length === 0) {
    problems.push(
      'foedrum.jsonc: list at least one repository under "repositories" for foedrum serve',
    );
  }
  if (config !== undefined && config.brewery === undefined) {
    problems.push(NAME_THE_BREWERY);
  }
  if (config !== undefined && (config.users ?? []).length === 0) {
    problems.push('foedrum.jsonc: list the GitHub users who may order work under "users"');
  }
  if (config !== undefined) {
    // The first entry of each recipe and repository: an entry's issues are found by their title,
    // which names both, so a second entry would open beside the first and hold it off.
    const first = new Map<string, number>();
    for (const [index, { recipe, repository }] of (config.schedules ?? []).entries()) {
      const key = `${recipe}\n${repository?.toLowerCase() ?? ''}`;
      const earlier = first.get(key);
      if (earlier === undefined) {
        first.set(key, index);
      } else {
        problems.push(
          `foedrum.jsonc: schedules[${index}] names the same recipe and repository as schedules[${earlier}]; list a recipe once for each repository`,
        );
      }
      if (loaded.valid && loaded.recipes.find(recipe) === undefined) {
        problems.push(
          `foedrum.jsonc: schedules[${index}] names the recipe "${recipe}", which the Brewery does not have`,
        );
      }
      if (config.turnedOff?.recipes?.includes(recipe)) {
        problems.push(
          `foedrum.jsonc: schedules[${index}] names the recipe "${recipe}", which turnedOff names: take the entry out of schedules, or ${recipe} out of turnedOff`,
        );
      }
      if (
        repository !== undefined &&
        !Object.keys(config.repositories).some((repo) => sameRepo(repo, repository))
      ) {
        problems.push(
          `foedrum.jsonc: schedules[${index}] names ${repository}, which is not one of the Brewery's repositories`,
        );
      }
    }
  }
  problems.push(
    ...scheduleOrderProblems(config?.schedules ?? [], loaded.valid ? loaded.duties : NO_DUTIES),
  );
  if (loaded.valid) {
    // A default that would build an issue nobody chose a recipe for stops the Brewery, and so does
    // any other setting that names what cannot fill its role.
    const defaulted = defaultRecipeProblem(config?.defaultRecipe, loaded.recipes);
    const unfit = [
      ...(defaulted === undefined ? [] : [defaulted]),
      ...roleProblems(config ?? {}, loaded),
    ];
    problems.push(...unfit.map(({ what, fix }) => `${what}: ${fix}`));
    problems.push(...loaded.turnedOffProblems);
  }
  // Every step's agent is defined and translates its level and effort, so no attempt finds out only
  // when it starts.
  if (agents !== undefined) {
    problems.push(...backupProblems(agents));
    const on = { agents, fallback: name };
    for (const step of loaded.valid ? loaded.catalog.stepLevels : []) {
      problems.push(...stepAgentProblems(step, on));
    }
  }
  // Only for a Brewery that has the key and may open the session: any other need not map its levels.
  if (config?.barkeeper !== undefined && !barkeeperTurnedOff(config) && agents !== undefined) {
    barkeeperProblems(config, agents, name, problems);
  }
  // A review runs on the Brewery's agent or a backup of it, each held to what the key names. What
  // the key leaves out falls back on what the agent has.
  if (config !== undefined && agents !== undefined && agent !== undefined) {
    for (const each of chainOf(agents, name)) {
      keyProblems('review', each, agentOf(agents, each) as Agent, config.review ?? {}, problems);
    }
  }
  return agents === undefined || agent === undefined ? undefined : { name, agent, agents };
};

/** What the Brewery's own files give serve's setup, and the problems they have, all at once. */
const readSetupFiles = ({ root, files }: Pick<ServeInputs, 'root' | 'files'>) => {
  const problems: string[] = [];
  const notFound = `not found in ${root}`;
  const config = read(
    'foedrum.jsonc',
    files.config,
    BreweryConfig,
    `${notFound}; run foedrum serve in the Brewery's checkout`,
    problems,
  );
  // Without the file, every default applies.
  const local = read('.foedrum/local.jsonc', files.local ?? '{}', LocalConfig, undefined, problems);
  const loaded = loadRecipes(files.brewery, config?.turnedOff, rolesOf(config));
  const resolved = breweryFileProblems(config, files, loaded, problems);
  if (!loaded.valid) problems.push(invalidRecipes(loaded.problems));

  const repositories = Object.entries(config?.repositories ?? {}).map(
    ([repo, repository]): ServeRepository => {
      const source = repository.source ?? 'local';
      const clone = local === undefined ? undefined : userClone(local, repo);
      if (source === 'local' && clone === undefined && local !== undefined) {
        problems.push(
          `.foedrum/local.jsonc: ${repo} has the source local, so name its clone in "clones"`,
        );
      }
      return {
        repo,
        ...(repository.alias === undefined ? {} : { alias: repository.alias }),
        source,
        base: `origin/${repository.base ?? DEFAULT_BASE}`,
        ...(clone === undefined ? {} : { clone }),
        tools: repository.tools,
        checks: repository.checks,
        ...(repository.checks.ciTestStep === undefined
          ? {}
          : { ciTestStep: repository.checks.ciTestStep }),
        ...(repository.testReport === undefined ? {} : { testReport: repository.testReport }),
        ...(repository.setup === undefined ? {} : { setup: repository.setup }),
        ...(repository.afterRules === undefined ? {} : { afterRules: repository.afterRules }),
        ...(repository.systemRun === undefined ? {} : { systemRun: repository.systemRun }),
        ...(repository.houseYeast === 'brewery' ? { houseYeast: 'brewery' as const } : {}),
        ...(repository.testMap === 'brewery'
          ? { testMap: breweryTestMap(files.testMaps ?? [], repo, problems) }
          : {}),
        ...(repository.sensitivePaths === undefined
          ? {}
          : { sensitivePaths: repository.sensitivePaths }),
        ...(repository.orderDependabot === undefined
          ? {}
          : { orderDependabot: repository.orderDependabot }),
        ...(repository.description === undefined ? {} : { description: repository.description }),
        ...(repository.projectFiles === false ? { projectFiles: false as const } : {}),
      };
    },
  );
  return { problems, config, local, loaded, resolved, repositories };
};

/**
 * The problems of the Brewery's own files that `serveSetup` finds, one line each and all at once,
 * without what doctor finds of this machine, gh's login among it: `recipe` and `order` refuse by
 * these before they record anything, so an order can still be placed offline.
 */
export const setupFileProblems = (inputs: Pick<ServeInputs, 'root' | 'files'>): string[] =>
  readSetupFiles(inputs).problems;

/** Everything serve sets up, or one line per problem, all of them at once. */
export const serveSetup = (inputs: ServeInputs): ServeSetupResult => {
  const { root, home, platform, env, files, diagnosis } = inputs;
  const { problems, config, local, loaded, resolved, repositories } = readSetupFiles(inputs);

  const agentChecked =
    inputs.facts === undefined || resolved === undefined || !loaded.valid
      ? undefined
      : checksOfAgents(
          agentsInUse(resolved.agents, resolved.name, loaded.catalog.stepLevels),
          resolved.name,
          loaded.catalog.stepLevels,
          config,
          inputs.facts,
        );
  // Only what a person must fix refuses: what the agent remembers of its attempts is told, not held.
  for (const { required, what, fix } of [
    ...diagnosis.problems,
    ...(agentChecked?.problems ?? []),
  ]) {
    if (required) problems.push(`${what}: ${fix}`);
  }
  // Elsewhere a check runs in bwrap or sandbox-exec, or not at all.
  const unsandboxedChecks = checksRunUnsandboxed(platform);
  if (
    unsandboxedChecks &&
    config?.isolation?.minimum === 'sandboxed' &&
    loaded.valid &&
    loaded.checks.any()
  ) {
    const { level, why } = diagnosis.isolation;
    problems.push(
      `foedrum.jsonc requires the sandboxed isolation level, and check steps would run at ${level} (${why})`,
    );
  }
  // A setup runs before brewer attempts as well as before check steps. On native Windows it has
  // no sandbox, which the checks' line above already says when a recipe has a check step;
  // elsewhere it runs in the check sandbox.
  const checksRefused = unsandboxedChecks && loaded.valid && loaded.checks.any();
  if (config?.isolation?.minimum === 'sandboxed' && unsandboxedChecks && !checksRefused) {
    for (const { repo, setup } of repositories) {
      if (setup === undefined) continue;
      problems.push(
        `foedrum.jsonc requires the sandboxed isolation level, and ${repo}'s setup runs outside a sandbox on native Windows`,
      );
    }
  }
  // doctor's row of the program the agent runs, which its kind names.
  const claude = diagnosis.tools.find(({ name }) => name === resolved?.agent.kind)?.path;

  if (
    problems.length > 0 ||
    config?.brewery === undefined ||
    resolved === undefined ||
    !loaded.valid ||
    claude === undefined
  ) {
    return { kind: 'refused', problems };
  }
  const { brewery } = config;
  // Serve gathers its facts without the Brewery's files, so their diagnosis cannot know the agent in
  // use: the level of its brewers is asked of the object of the agent resolved here.
  const { isolation } =
    inputs.facts === undefined
      ? diagnosis
      : isolationOf(programOf(resolved.agent.kind), inputs.facts);
  const sandbox = isolation.level === 'sandboxed';
  const { sandboxedMachine = sandbox } = diagnosis;
  const workRoot = workRootOf(local, home, brewery);
  // What was read of each repository's own files outlives every setup of this serve.
  const projects = inputs.projects ?? projectReads();
  const roles = rolesOf(config);
  const shelf = projectShelf(loaded, {
    brewery: files.brewery,
    turnedOff: config.turnedOff,
    unsandboxed: unsandboxedChecks,
    counts: (repo) =>
      repositories.find((each) => sameRepo(each.repo, repo))?.projectFiles !== false,
    reads: projects,
    sanitizer: roles.sanitizerBrewer,
    stepAgents: { agents: resolved.agents, fallback: resolved.name },
  });
  // Asked with no commit, so no repository's own file: a batch's is `sanitizerAt`'s to give.
  const sanitizer = shelf.brewer(roles.sanitizerBrewer);
  return {
    kind: 'ready',
    setup: {
      files,
      again: (next) => serveSetup({ ...inputs, files: next, projects }),
      projects,
      sanitizerAt: (asked) => shelf.brewer(roles.sanitizerBrewer, asked),
      brewery,
      workRoot,
      store: storePath(root),
      stateWorktree: stateWorktreePath(workRoot),
      repositories,
      agent: resolved.name,
      models: resolved.agent,
      agents: resolved.agents,
      recipes: shelf.recipes,
      defaultRecipe: roles.defaultRecipe,
      pullRequestRecipe: roles.pullRequestRecipe,
      evaluationRecipe: roles.evaluationRecipe,
      unscheduled: missingSchedules(config.schedules ?? [], loaded.duties),
      webAccess: config.webAccess ?? true,
      brewers: shelf.brewers,
      ...(sanitizer === undefined ? {} : { sanitizer }),
      ...(files.houseYeast === undefined ? {} : { houseYeast: files.houseYeast }),
      checks: shelf.checks,
      intake: {
        users: config.users ?? [],
        capacity: config.concurrency ?? DEFAULT_CONCURRENCY,
        openOrders: config.openOrders ?? DEFAULT_OPEN_ORDERS,
        pollEveryMs: durationMs(config.pollEvery ?? DEFAULT_POLL),
        repositories: intakeRepositories(config),
      },
      github: { hostname: githubHostname(config) },
      ...(agentChecked === undefined ? {} : { agentNotes: agentChecked.startNotes }),
      claude,
      sandbox,
      ...(sandboxedMachine === sandbox ? {} : { checksSandbox: sandboxedMachine }),
      unsandboxedChecks,
      brewerEnv: {
        base: brewerBaseEnv(env, platform),
        forced: brewerForcedEnv(),
      },
      // This machine's word before the Brewery's.
      keepAwake: local?.keepAwake ?? config.keepAwake ?? true,
      ...(local?.notify === undefined
        ? {}
        : {
            notify: {
              command: commandLine(local.notify, platform),
              ...(local.quietHours === undefined ? {} : { quietHours: local.quietHours }),
            },
          }),
      lessonRepeats: config.lessonRepeats ?? DEFAULT_LESSON_REPEATS,
      subOrderLines: config.planning?.subOrderLines ?? DEFAULT_SUB_ORDER_LINES,
      subOrderMostLines: config.planning?.subOrderMostLines ?? DEFAULT_SUB_ORDER_MOST_LINES,
      schedules: config.schedules ?? [],
      ...(config.checkConcurrency === undefined
        ? {}
        : { checkConcurrency: config.checkConcurrency }),
      barkeeperDecidesReady: config.barkeeperDecidesReady !== false,
      ...(config.reviewConcurrency === undefined
        ? {}
        : { reviewConcurrency: config.reviewConcurrency }),
      ...(config.review === undefined ? {} : { review: config.review }),
      ...(config.fixLines === undefined ? {} : { fixLines: config.fixLines }),
      fixBrewer: (name) => {
        const found = shelf.brewer(name);
        if (found === undefined) return undefined;
        // A small fix runs on the Brewery's agent, which translates the levels of its steps alone.
        const step = loaded.catalog.stepLevels.find(
          ({ brewer, agent = resolved.name }) => brewer === name && agent === resolved.name,
        );
        const model = step?.model ?? 'standard';
        const effort = step?.effort ?? 'moderate';
        return {
          instructions: found.instructions,
          brewer: { ...found.brewer, model, effort },
        };
      },
    },
  };
};
