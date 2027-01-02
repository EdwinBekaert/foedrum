// foedrum.jsonc: the Brewery's repositories and permission ceiling
// (docs/design/recipes/configuration.md).

import { Repo } from './events.ts';
import { LensName, PathSafeId, RepositoryAlias } from './ids.ts';
import { Effort, ModelLevel } from './models.ts';
import {
  CeilingTool,
  Command,
  Duration,
  durationMs,
  KindName,
  RelativePath,
  withinCeiling,
} from './primitives.ts';
import { z } from './zod.ts';

// null: the repository has no such check; a gravity reading skips it and records the skip.
const check = Command.nullable();

/** The lines of `command`, one per platform it names; none for no command. */
const linesOf = (command: Command | undefined): string[] =>
  command === undefined
    ? []
    : typeof command === 'string'
      ? [command]
      : [command.run, command.windows, command.macos, command.linux].filter(
          (line) => line !== undefined,
        );

/** Whether every line of `command` holds `placeholder`. */
const holds =
  (placeholder: string) =>
  (command: Command): boolean =>
    linesOf(command).every((line) => line.includes(placeholder));

/**
 * `line` with a sample commit id for `{base}` and `{merged}`: a ceiling star never stands for `{`
 * or `}`, so the placeholders would always fail it.
 */
const withCommit = (line: string): string => line.replace(/\{(?:base|merged)\}/g, 'a'.repeat(40));

/**
 * Every check is required, so a missing one is always an explicit null; `testChanged`, `testFiles`,
 * `testMerged` and `kinds` are not: each is a narrower or extra run beside `test`, which a
 * repository may lack.
 */
const Checks = z
  .strictObject({
    build: check,
    typecheck: check,
    lint: check,
    format: check,
    test: check,
    testChanged: Command.refine(
      holds('{base}'),
      'Must hold {base}, where a check step puts the commit the change starts from',
    )
      .optional()
      .describe(
        "The test of the changed code a check step runs in place of test, from {base}; {merged}, when it holds it, is the base of main the checked tip holds, so the files only main changed since {base} can be left out; setting it says the pull request's checks run the full test",
      ),
    testFiles: Command.refine(
      holds('{files}'),
      'Must hold {files}, where the mutant step puts the test files to run',
    )
      .optional()
      .describe(
        "The command that runs only the test files {files} names, separated by spaces; with it, a mutant's run runs only the test files Brett names for it and the test files the batch added or changed",
      ),
    testMerged: Command.optional().describe(
      "The test line the checks of an open pull request's merged tree run in place of test, usually test without its coverage flags, since nothing reads the coverage of that run; a check step's own run keeps test",
    ),
    kinds: z
      .record(
        KindName,
        Command.refine(
          holds('{files}'),
          'Must hold {files}, where a check step puts the changed test files of the kind',
        ),
      )
      .optional()
      .describe(
        "The command per test kind the test map lists, which runs only the test files {files} names and writes the kind's coverage report; a check step runs it right after test when the batch changed a test file of the kind",
      ),
    ciTestStep: z
      .string()
      .refine((name) => name.trim() !== '', 'Must not be empty')
      .optional()
      .describe(
        "The name of the step of the repository's CI jobs that runs its tests: a failed job whose first failed step comes before it never ran the tests, so it runs again and counts no round",
      ),
  })
  .refine((checks) => checks.testChanged === undefined || checks.test !== null, {
    message: 'A testChanged needs a test check, which the pull request runs in full',
    path: ['testChanged'],
  })
  .refine((checks) => checks.testFiles === undefined || checks.test !== null, {
    message: 'A testFiles needs a test check, whose tests it runs a few files of',
    path: ['testFiles'],
  })
  .refine((checks) => checks.testMerged === undefined || checks.test !== null, {
    message: 'A testMerged needs a test check, whose line it replaces on the merged tree',
    path: ['testMerged'],
  })
  .describe('The command behind each check recipes name, or null when the repository has none');

/** Where the structured report of the test check is, for a test map's freshness. */
const TestReport = z.discriminatedUnion('format', [
  z.strictObject({
    format: z.literal('tap'),
    path: RelativePath.optional().describe('Without a path, the test command writes TAP to stdout'),
  }),
  z.strictObject({ format: z.literal('junit'), path: RelativePath }),
]);
export type TestReportConfig = z.infer<typeof TestReport>;

/** Which open issues of a repository the intake claims: those with all the labels. */
export const IntakeFilter = z
  .strictObject({
    labels: z.array(z.string().min(1)).min(1).describe('Labels an issue must all have'),
    milestone: z.string().min(1).optional().describe('The milestone an issue must be in'),
  })
  .describe('Polls the repository for issues to claim and brew; without it, none are');
export type IntakeFilter = z.infer<typeof IntakeFilter>;

/** A branch name git reads as one: no option, range, reflog entry or empty segment. */
const BranchName = z
  .string()
  .regex(
    /^(?![-./])(?!.*\.\.)(?!.*\/\/)(?!.*\/\.)(?!.*\.lock$)[A-Za-z0-9._/-]{1,200}(?<![/.])$/,
    'Must be a branch name such as "main" or "release/2.x"',
  );

export const RepositorySource = z.enum(['local', 'managed']);
export type RepositorySource = z.infer<typeof RepositorySource>;

/**
 * The host gh reaches `api` by, since GitHub is reached only through gh's own login:
 * `github.com` for https://api.github.com, a GitHub
 * Enterprise host for https://<host>/api/v3, `github.localhost` for http://api.github.localhost;
 * `undefined` for any other URL.
 */
export const githubHostOf = (api: string): string | undefined => {
  const parsed = URL.parse(api);
  if (parsed === null || parsed.username !== '' || parsed.password !== '') return undefined;
  if (parsed.search !== '' || parsed.hash !== '' || parsed.port !== '') return undefined;
  const { protocol, hostname } = parsed;
  const path = parsed.pathname.replace(/\/$/, '');
  if (protocol === 'http:') {
    return hostname === 'api.github.localhost' && path === '' ? 'github.localhost' : undefined;
  }
  if (protocol !== 'https:') return undefined;
  if (hostname === 'api.github.com') return path === '' ? 'github.com' : undefined;
  if (hostname.endsWith('github.localhost')) return undefined;
  return path === '/api/v3' ? hostname : undefined;
};

/** Where the GitHub REST API is: an API root gh reaches by its host. */
const GitHubApi = z
  .url()
  .refine(
    (url) => githubHostOf(url) !== undefined,
    'Must be https://api.github.com, https://<host>/api/v3 for GitHub Enterprise, or http://api.github.localhost',
  );

/** A GitHub login: letters, digits and single hyphens, never at either end, at most 39. */
const GitHubLogin = z
  .string()
  .regex(
    /^(?!.*--)[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/,
    'Must be a GitHub login such as "octocat"',
  );

const PollEvery = Duration.refine((duration) => {
  const ms = durationMs(duration);
  return ms >= 30_000 && ms <= 3_600_000;
}, 'Must be from "30s" to "1h"');

/**
 * A glob of paths as git names them, relative to the repository with `/` between folders, read by
 * `posix.matchesGlob`: one that starts at `/` or `!`, holds a `\` or has a `.` or `..`
 * segment would match nothing git names, or not what it seems to.
 */
export const SensitivePath = z
  .string()
  .refine(
    (glob) =>
      glob.trim() !== '' &&
      !/^[/!]/.test(glob) &&
      !glob.includes('\\') &&
      !glob.split('/').some((segment) => segment === '.' || segment === '..'),
    'Must be a path glob relative to the repository, with / between folders, such as "src/auth/**"',
  );

const RepositorySetup = z.strictObject({ command: Command, timeout: Duration });
export type RepositorySetup = z.infer<typeof RepositorySetup>;

// The refinement also runs on a text that is no duration, which `Duration` already refuses: that
// one reads as NaN here and passes, so it gets one issue, not two.
const RepositoryAfterRules = RepositorySetup.extend({
  timeout: Duration.refine(
    (duration) => !(durationMs(duration) > 3_600_000),
    'Must be at most "1h"',
  ),
});

/** The longest time a started app is given to fail before it counts as running. */
const MAX_SETTLE_MS = 300_000;

// A text that is no duration reads as NaN here and passes, which `Duration` already refuses.
const Settle = Duration.refine(
  (duration) => !(durationMs(duration) > MAX_SETTLE_MS),
  'Must be at most "5m"',
);

const BriefLines = z
  .int()
  .min(1)
  .default(30)
  .describe(
    "How many of the last lines of the run's log and of the build's output a guest brief shows",
  );

/**
 * What a repository's system run is: a `command` that runs the system and ends, or a `start` that
 * starts the app and gives it `settle` to fail (docs/design/checks/check-steps.md).
 */
const SystemRun = z.union([
  z.strictObject({ command: Command, briefLines: BriefLines }),
  z.strictObject({
    start: Command,
    settle: Settle.default('10s').describe('How long a started app is given to fail; at most "5m"'),
    briefLines: BriefLines,
  }),
]);
export type SystemRun = z.infer<typeof SystemRun>;

/** The system run of a repository that names none; it fails where `npm start` has nothing to start. */
export const DEFAULT_SYSTEM_RUN: SystemRun = { start: 'npm start', settle: '10s', briefLines: 30 };

/** The changed lines a plan aims each sub-order at when `planning.subOrderLines` is not set. */
export const DEFAULT_SUB_ORDER_LINES = 1500;

/** The most changed lines a sub-order holds when `planning.subOrderMostLines` is not set. */
export const DEFAULT_SUB_ORDER_MOST_LINES = 2500;

/** The longest description of a repository. */
export const MAX_DESCRIPTION_LENGTH = 200;
const RepositoryDescription = z
  .string()
  .regex(/\S/, 'Must not be empty')
  .max(MAX_DESCRIPTION_LENGTH)
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, 'Must be one line');

const RepositoryConfig = z
  .strictObject({
    checks: Checks,
    testReport: TestReport.optional(),
    setup: RepositorySetup.optional().describe(
      "Runs in the worktree of a brewer attempt with a shell before the brewer and in a check step's before its checks, in the check sandbox with the network kept",
    ),
    afterRules: RepositoryAfterRules.optional().describe(
      'Runs in a worktree with a shell after its rules are written, in the check sandbox with the network kept; what it changes is committed',
    ),
    systemRun: SystemRun.optional().describe(
      'What the system run of a proven Dependabot bump is, once on its head after its checks: a command that runs the system and ends, or a start that starts the app; default start npm start with a settle of 10s',
    ),
    tools: z
      .array(CeilingTool)
      .default([])
      .describe(
        "Toolchain rules added to every brewer's allowlist but a pilot's and a Hop scout's, within the permission ceiling",
      ),
    houseYeast: z
      .enum(['repo', 'brewery'])
      .default('repo')
      .describe('Where repository-layer house-yeast rules are kept'),
    testMap: z
      .enum(['repo', 'brewery'])
      .default('repo')
      .describe(
        "Where the test map is kept: the repository's .foedrum/test-map.jsonc, or the Brewery's test-maps/<owner>/<name>.jsonc",
      ),
    alias: RepositoryAlias.optional().describe(
      'The short name that starts the batch ids of its claimed issues; required with an intake',
    ),
    intake: IntakeFilter.optional(),
    source: RepositorySource.optional().describe(
      "Where attempt worktrees come from: the user's clone (local, the default) or a managed clone",
    ),
    base: BranchName.optional().describe(
      'The branch attempts start from, at origin/<base> after a fetch; default main',
    ),
    sensitivePaths: z
      .array(SensitivePath)
      .optional()
      .describe(
        "Path globs whose files a batch's status comment names when its change touches them; never an approval or a block",
      ),
    orderDependabot: z
      .boolean()
      .optional()
      .describe(
        'Whether serve orders by itself a Dependabot bump of this repository that GitHub proves, as foedrum pr would, and starts the later round of a pull request a guest tasting reviewed that Dependabot or a login in users opened; false orders nothing by itself, and foedrum pr still works; default true',
      ),
    projectFiles: z
      .boolean()
      .optional()
      .describe(
        "Whether the repository's own recipes, brewers and lenses in .foedrum/ count for its new orders, over the Brewery's and Foedrum's; false uses the Brewery's and Foedrum's only, and a batch already running keeps the files it began with; default true",
      ),
    description: RepositoryDescription.optional().describe(
      'What the repository is for, in one line, which the system map shows the planners and foedrum doctor',
    ),
  })
  .refine((repository) => repository.intake === undefined || repository.alias !== undefined, {
    message: 'An intake needs an alias, for the batch ids of the issues it claims',
    path: ['alias'],
  })
  .refine((repository) => !repository.testReport || repository.checks.test !== null, {
    message: 'A test report needs a test check',
    path: ['testReport'],
  });

/** A weekday as a schedule's `on` names it. */
const Weekday = z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);

/**
 * An entry of `schedules`: serve opens a Brewery issue labelled recipe:<recipe> when it is due. Which
 * recipes and repositories exist is the Brewery's, checked where serve's setup is read.
 */
export const Schedule = z.strictObject({
  recipe: PathSafeId.describe('The recipe whose issue serve opens, labelled recipe:<recipe>'),
  every: z
    .string()
    .regex(/^[1-9]\d{0,3}d$/, 'Must be a whole number of days from "1d" to "9999d"')
    .describe('How many days after the last issue was opened the next one is due: "7d"'),
  on: Weekday.optional().describe('The weekday the next issue waits for, in the machine time zone'),
  at: z
    .string()
    .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Must be HH:MM on a 24-hour clock')
    .optional()
    .describe("The local time of day the next issue waits for, in the machine's time zone"),
  repository: Repo.optional().describe(
    "The target repository, one of the Brewery's, written on the first line of the issue",
  ),
  body: z
    .string()
    .optional()
    .describe(
      'The text of the issue after the repository line, such as "lenses: design-conformance"',
    ),
  after: PathSafeId.optional().describe(
    'The recipe of another entry with the same repository: this entry waits until that entry has an issue newer than its own last one, whose batch asked its list or ended, or which is closed or 28 days old; an entry of a recipe that cleans up names one of a recipe that learns',
  ),
});
export type Schedule = z.infer<typeof Schedule>;

/**
 * The recipes, brewers and lenses a Brewery turns off, by name; which of them exist, and what still
 * needs them, is checked where the files are loaded (docs/design/recipes/configuration.md).
 */
export const TurnedOff = z.strictObject({
  recipes: z
    .array(PathSafeId)
    .optional()
    .describe('Recipes no order is offered or started with; a batch already on one goes on'),
  brewers: z.array(PathSafeId).optional().describe('Brewers no recipe in use names'),
  lenses: z
    .array(LensName)
    .optional()
    .describe('Lenses no recipe or brewer in use reads, as diff/<name> or plan/<name>'),
});
export type TurnedOff = z.infer<typeof TurnedOff>;

export const BreweryConfig = z
  .strictObject({
    $schema: z.string().optional().describe('The JSON Schema of this file, for editors'),
    brewery: Repo.optional().describe(
      "The Brewery's own owner/name on GitHub; foedrum serve needs it",
    ),
    githubApi: GitHubApi.optional().describe(
      "The GitHub REST API's base URL; default https://api.github.com",
    ),
    users: z
      .array(GitHubLogin)
      .optional()
      .describe(
        "The GitHub users who may order work: a Brewery issue one of them opened, or a target repository's issue whose intake labels one of them added; a team adds its colleagues here",
      ),
    concurrency: z
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe('How many batches may be Ordered or Brewing at once; default 1'),
    checkConcurrency: z
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe(
        'How many check steps may run at once across every batch; a due check past it waits for one to end, and brewer steps never wait; default no cap',
      ),
    barkeeperDecidesReady: z
      .boolean()
      .optional()
      .describe(
        'Whether a pull request Foedrum opened stays a draft until the Barkeeper, or an assistant session, or a person gives its head a verdict with `foedrum ready`; false marks it ready once its checks pass; default true',
      ),
    fixBrewers: z
      .array(PathSafeId)
      .min(1)
      .max(20)
      .optional()
      .describe(
        'The brewers `foedrum fix` may name, of those that write and commit; default scrivener-docs, nipper, gauger and finer-fine',
      ),
    fixLines: z
      .int()
      .min(1)
      .max(1000)
      .optional()
      .describe(
        'The most changed lines a fix of `foedrum fix` may hold, tests included; a larger change goes back with `foedrum send-back`; default 50',
      ),
    reviewConcurrency: z
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe(
        'How many review sessions of `foedrum review` and fixes of `foedrum fix` may run at once; they take no brewing slot; default 2',
      ),
    helperConcurrency: z
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe(
        'How many helpers of `foedrum helper` may run at once; they take no brewing slot; default 2',
      ),
    lessonRepeats: z
      .int()
      .min(1)
      .optional()
      .describe(
        'How many distinct batches must cite a proposal of a learning list before it reaches a person; default 2',
      ),
    planning: z
      .strictObject({
        subOrderLines: z
          .int()
          .min(1)
          .optional()
          .describe(
            `The changed lines a plan aims each sub-order at when it splits an order; default ${DEFAULT_SUB_ORDER_LINES}`,
          ),
        subOrderMostLines: z
          .int()
          .min(1)
          .optional()
          .describe(
            `The most changed lines a sub-order holds: an order under it stays whole; at least subOrderLines; default ${DEFAULT_SUB_ORDER_MOST_LINES}`,
          ),
      })
      // Compared as serve reads them, defaults filled in, so an aim alone past the default most is refused too.
      .superRefine((planning, ctx) => {
        const aim = planning.subOrderLines ?? DEFAULT_SUB_ORDER_LINES;
        const most = planning.subOrderMostLines ?? DEFAULT_SUB_ORDER_MOST_LINES;
        // A value its own rule refuses is reported there, once.
        if (!Number.isInteger(aim) || !Number.isInteger(most) || most < 1 || most >= aim) return;
        ctx.addIssue({
          code: 'custom',
          message: `Must be at least subOrderLines (${aim}); it is ${most}${planning.subOrderMostLines === undefined ? ' when it is not set' : ''}`,
          path: ['subOrderMostLines'],
        });
      })
      .optional()
      .describe('How plans are cut into sub-orders'),
    agent: PathSafeId.optional().describe(
      'The agent of models.jsonc a brewer step that names none runs on; default claude_sub. Changing it is the switch: a running serve takes it over',
    ),
    barkeeper: z
      .strictObject({
        agent: PathSafeId.optional().describe("The agent of models.jsonc; default the Brewery's"),
        model: ModelLevel.optional().describe('The model level; default strong'),
        effort: Effort.optional().describe('The effort; default moderate'),
      })
      .optional()
      .describe('What the session of foedrum barkeeper runs as'),
    review: z
      .strictObject({
        model: ModelLevel.optional().describe(
          'The model level; default the first of strong, standard and light the agent names',
        ),
        effort: Effort.optional().describe('The effort; default moderate, else small'),
      })
      .optional()
      .describe("The model level and effort of a review, on the Brewery's agent"),
    openOrders: z
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe(
        'How many orders may be planned or built at once: a new order waits while that many are open; an order that only waits (for a person, another batch, a merge, a release or an evaluation issue) is not open; default 3',
      ),
    pollEvery: PollEvery.optional().describe(
      'How often the intake polls GitHub, from "30s" to "1h"; default "60s"',
    ),
    isolation: z
      .strictObject({
        minimum: z
          .enum(['sandboxed', 'permissions only'])
          .describe('The lowest isolation level the Brewery runs at'),
      })
      .optional()
      .describe('The isolation the Brewery needs; for now only check steps refuse to run below it'),
    keepAwake: z
      .boolean()
      .optional()
      .describe(
        'Whether brew and serve keep the machine from sleeping on its idle timer while an attempt runs; default true',
      ),
    permissionCeiling: z
      .array(CeilingTool)
      .default([])
      .describe('The most any repository may add to its brewers; a rule covers narrower ones'),
    defaultRecipe: PathSafeId.optional().describe(
      'The recipe foedrum brew runs for an issue with no recipe:<name> label and foedrum mash starts, of type mash; default mash-in',
    ),
    pullRequestRecipe: PathSafeId.optional().describe(
      'The recipe that reviews a claimed pull request, with "guest": true; default guest-tasting',
    ),
    barkeeperRecipe: PathSafeId.optional().describe(
      "The one recipe the Barkeeper orders, of type brew, which opens a pull request and is no guest's; default nip",
    ),
    evaluationRecipe: PathSafeId.optional().describe(
      "The recipe of the issue that evaluates a change to text a model reads, of type brew with a measureText check and no guest's; default split-batch",
    ),
    sanitizerBrewer: PathSafeId.optional().describe(
      'The brewer that cleans the text of a claimed issue, whose output.schema is sanitized; default sanitizer',
    ),
    turnedOff: TurnedOff.optional().describe(
      "Names of the Brewery's and Foedrum's recipes, brewers and lenses to turn off",
    ),
    webAccess: z
      .boolean()
      .optional()
      .describe(
        "Whether a Hop scout looks an order's outside questions up on the web; when off, its step is skipped and the plan is told they were not looked up; default true",
      ),
    schedules: z
      .array(Schedule)
      .optional()
      .describe(
        'The Brewery issues serve opens when they are due, each for one recipe; foedrum init writes the repitch entry every 28d and the rack entry every 28d after it',
      ),
    repositories: z
      .record(Repo, RepositoryConfig)
      .describe('The target repositories, by owner/name'),
  })
  .superRefine((config, ctx) => {
    const seen = new Set<string>();
    // Batch ids start with the alias, so two repositories never share one.
    const aliases = new Map<string, string>();
    for (const [repo, repository] of Object.entries(config.repositories)) {
      // GitHub names are case-insensitive: two spellings would be one repository.
      if (seen.has(repo.toLowerCase())) {
        ctx.addIssue({
          code: 'custom',
          message: `${repo} is already listed in another case`,
          path: ['repositories', repo],
        });
      }
      seen.add(repo.toLowerCase());
      const { alias } = repository;
      if (alias !== undefined) {
        const other = aliases.get(alias);
        if (other !== undefined) {
          ctx.addIssue({
            code: 'custom',
            message: `The alias ${alias} is already the alias of ${other}`,
            path: ['repositories', repo, 'alias'],
          });
        }
        aliases.set(alias, other ?? repo);
      }
      for (const [index, tool] of repository.tools.entries()) {
        if (!withinCeiling(tool, config.permissionCeiling)) {
          ctx.addIssue({
            code: 'custom',
            message: `${tool} is outside the permission ceiling`,
            path: ['repositories', repo, 'tools', index],
          });
        }
      }
      // The brewers' shell is allowed this line, so it stays within the ceiling like a tool does.
      for (const line of linesOf(repository.checks.testChanged)) {
        if (!withinCeiling(`run(${withCommit(line)})`, config.permissionCeiling)) {
          ctx.addIssue({
            code: 'custom',
            message: `${line} is outside the permission ceiling`,
            path: ['repositories', repo, 'checks', 'testChanged'],
          });
        }
      }
    }
  });
export type BreweryConfig = z.infer<typeof BreweryConfig>;
