// The check runner: runs a check step's checks in its worktree until one does not pass (every one,
// for a claimed pull request's), and a red proof through mapped-proof.ts. No model. The rules are
// docs/design/checks/check-steps.md's.

import { type AttemptRef, attemptKey } from '../engine/attempt-key.ts';
import { mergedBase, mergedBaseOnLine } from '../engine/base-merge.ts';
import type { Env } from '../engine/brewer-env.ts';
import type { AttemptEnd, BrewerRunner } from '../engine/brewer-runner.ts';
import { passedTreeBefore } from '../engine/check-readings.ts';
import type { Batch, State } from '../engine/fold.ts';
import { PULL_REQUEST_RECIPE } from '../engine/pull-request-claims.ts';
import type { StepChecks } from '../engine/recipe-files.ts';
import type { Asked } from '../engine/recipes.ts';
import { askedOf, type Repositories } from '../engine/shelf.ts';
import type { AttemptProgress } from '../engine/supervisor.ts';
import type { CoverageFormat, ReadCoverage } from '../formats/coverage-report.ts';
import { checksRunUnsandboxed } from '../platform/check-sandbox.ts';
import { foldsCase } from '../platform/paths.ts';
import type { ExecProcess } from '../platform/processes.ts';
import {
  DEFAULT_SYSTEM_RUN,
  type RepositorySetup,
  type SystemRun,
  type TestReportConfig,
} from '../schemas/brewery-config.ts';
import type { GravityReading, WorktreeRef } from '../schemas/events.ts';
import { durationMs } from '../schemas/primitives.ts';
import type { CheckRef } from '../schemas/recipe.ts';
import { isAncestorIn } from '../workspace/clone-git.ts';
import type { Git } from '../workspace/git.ts';
import type { CommitTree } from '../workspace/merge-tree-git.ts';
import { createFailingNames } from './failing-names.ts';
import {
  blocked,
  commandLine,
  NO_CHECKS,
  type PlannedCheck,
  passed,
  planChecks,
  type RepositoryChecks,
  ranChanged,
  settleReadings,
  testFilesLine,
} from './gravity.ts';
import {
  agreed,
  type BaseOnce,
  createStaleMap,
  type Fresh,
  onlyDocsChanged,
  surveyNeedsNoRun,
  withStale,
} from './map-agreement.ts';
import { createMappedProof } from './mapped-proof.ts';
import {
  coveragePath,
  fileReports,
  folderAt,
  kindCoveragePath,
  moduleReports,
  pathsOf,
  type ReportFiles,
  type StepMaps,
  stepModules,
  testReportPath,
} from './module-reports.ts';
import { createNamesSince } from './names-since.ts';
import type { MappedReport } from './red-proof.ts';
import { checksEnv, readingOn, runLine, runSetup, setupRunOf, type TimedRun } from './setup.ts';
import { checkedTip, keptPaths, readDiff } from './step-commits.ts';
import { type KindRun, planKinds } from './test-kinds.ts';
import {
  clearReportPaths,
  type EffectiveModule,
  type MapRead,
  type ReadManifestFreshness,
  type ReadTestMapAt,
  reportPaths,
  type touchedPaths,
  unclearable,
} from './test-map.ts';
import type { MeasuredText, TextMeasureEnd } from './text-measure.ts';
import { createUncoveredCheck } from './uncovered-check.ts';

export type { RepositorySetup };

export interface CheckRunnerOptions {
  /** The folded state: the driver's, which has recorded the attempt's start and worktree. */
  state: () => State;
  /** The checks of the recipes' check steps (`loadRecipes`). */
  checks: StepChecks;
  /** The Brewery's repositories, which say what a batch asks its recipe's steps with. */
  repositories?: Repositories;
  /** The commands of a repository's checks (`foedrum.jsonc`), or undefined when it lists none. */
  repositoryChecks: (repo: string) => RepositoryChecks | undefined;
  /** The test report `foedrum.jsonc` names: where a run's tests outside the test map are found. */
  testReport: (repo: string) => TestReportConfig | undefined;
  exec: ExecProcess;
  /**
   * What a repository's system run is (`foedrum.jsonc`'s `systemRun`), or undefined when it names
   * none: the default run, `npm start` settled after 10 s.
   */
  systemRun?: (repo: string) => SystemRun | undefined;
  /** A repository's setup and its process runner: the checks' sandbox with the network kept. */
  setup?: { of: (repo: string) => RepositorySetup | undefined; exec: ExecProcess };
  /**
   * Whether a step is the Cellarman's, whose failed route hands a Gauger round back as a findings
   * route does: a red proof may prove such a round by passing. Without it, no failed route does.
   */
  cellarman?: (recipe: string, stepId: string, asked?: Asked) => boolean;
  /**
   * Whether a step is the lone Taster that reads the tests right after the red proof: it reads the
   * round its own findings send back, so such a round on code may rewrite the first round's tests.
   */
  testsTaster?: (recipe: string, stepId: string, asked?: Asked) => boolean;
  /**
   * A scratch worktree of a commit of a repository, where a red proof applies a surviving mutant's
   * edit to prove a Gauger round a mutant step's findings route sent back. Without it no such round
   * that adds a test is proven.
   */
  tree?: (repo: string) => CommitTree;
  /** git, for the commits of the step a red proof proves. */
  git: Git;
  /**
   * The clone a repository's attempt worktrees are added to, where git reads the proven step's
   * commits: never the attempt's worktree, which git would find by its `.git` file.
   */
  clone: (repo: string) => string;
  /** Default the file system's. */
  reports?: ReportFiles;
  /** The brewers' environment: its minimal base and the runner's forced variables. */
  env: { base: Env; forced: Env };
  clock: () => Date;
  /** Default this process's. */
  platform?: NodeJS.Platform;
  /**
   * Whether this machine is at the sandboxed isolation level, whatever agent runs (serve's
   * `checksSandbox`, else its `sandbox`). The batch of a claimed pull request runs a stranger's
   * head: at the permissions-only level, or on native Windows, its check step ends blocked on the
   * environment before the repository's setup runs.
   */
  sandbox?: boolean;
  /**
   * One attempt of a measuring step in a worktree (`runTextMeasure` with the real files and
   * comparison); `before` is the measuring the attempt before it sent back to the brewer. Without
   * it, such a step is blocked on the environment.
   */
  textMeasure?: (
    worktree: TreeIn,
    before: MeasuredText | undefined,
    signal: AbortSignal,
    /** The commit the batch's change starts from, which the old text is read at; none when it has none. */
    base: string | undefined,
    /** The batch's id, which names the records of its measuring. */
    batchId: string,
    /** The batch's recipe, which a stop names. */
    recipe?: string,
  ) => Promise<TextMeasureEnd>;
  /** The recipe that reviews a claimed pull request, which a stop names; guest-tasting by default. */
  pullRequestRecipe?: string;
  /** The record of what was sent back, for runners that replace each other; its own by default. */
  sentBack?: SentBack;
  /** The test maps of a repository by commit, and the readers of a worktree's reports. */
  testMap?: {
    at: ReadTestMapAt;
    /** Default the file system's. */
    reports?: (pattern: string, root: string) => { paths: string[] } | { refused: string };
    /** Where a repository's map is kept; default in the repository. */
    keptIn?: (repo: string) => 'repo' | 'brewery';
    /** A map's manifests against a worktree's files; default git's. */
    manifests?: ReadManifestFreshness;
    /** The paths among some globs that a range of commits changed, read in the clone; default git's. */
    touched?: ReturnType<typeof touchedPaths>;
    /**
     * A module's coverage report in a worktree, with the folders its tests may have run in.
     * Default the file system's.
     */
    coverage?: (
      format: CoverageFormat,
      path: string,
      root: string,
      folders: readonly string[],
    ) => ReadCoverage;
    /** A worktree's real path, where a sandboxed run writes its absolute paths. Default the file system's. */
    realPath?: (path: string) => string;
    /** Whether a report path is a folder. Default the file system's. */
    isFolder?: (path: string) => boolean;
    /** Whether a file a test's location may name is there. Default the file system's. */
    exists?: (path: string) => boolean;
    /** A changed file's text in a worktree, by its path in the repository. Default the file system's. */
    source?: (path: string, root: string) => string | undefined;
  };
}

/**
 * The checks of a tree in a worktree, the repository's setup first: what a check step's attempt
 * runs, and the run on an open pull request's merged tree.
 */
export type CheckTree = (
  refs: readonly CheckRef[],
  worktree: TreeIn,
  deadlineAt: string,
  signal: AbortSignal,
  /** For a merged tree, the commits it merges: where its test maps are read. */
  merged: MergedCommits,
) => Promise<AttemptEnd>;

/** The commits of an open pull request's merged tree: its head and the base's tip. */
export interface MergedCommits {
  head: string;
  tip: string;
}

/** Where a tree is: its repository and its folder. */
export type TreeIn = Pick<WorktreeRef, 'repo' | 'path'>;

/**
 * The repository's test check run in a scratch tree, its setup first, and the test reports the
 * modules wrote where the test map says; or why it did not run or its reports cannot be read.
 */
export type TestRun = (
  tree: TreeIn,
  modules: readonly EffectiveModule[],
  deadlineAt: string,
  signal: AbortSignal,
  scope?: TestScope,
) => Promise<TestRunEnd>;

/**
 * What a test run is asked for besides the whole test check: a repository that names no
 * `testFiles` command runs the whole check whatever the scope.
 */
export interface TestScope {
  /** Run only these test files, by their paths in the tree, through the `testFiles` command. */
  files?: readonly string[];
}

/**
 * What a test run read: the test check's reading and each module's reports, or why none. `files` is
 * the test files a scoped run ran, absent for a run of the whole check.
 */
export type TestRunEnd =
  | {
      kind: 'ran';
      reading: GravityReading;
      reports: readonly MappedReport[];
      files?: readonly string[];
    }
  | { kind: 'unrun'; why: string };

/**
 * What a batch's measuring step starts its next attempt from (the `next` of its end), by batch, with
 * the first attempt of the run it was made in. An attempt that read no result (the comparison failed,
 * the step was cancelled) leaves it for the retry; an end that read a result and has no `next` forgets
 * it, and so does the first attempt of a later run (a rewind or a recipe choice), so that run
 * measures the text as it is then.
 */
export type SentBack = Map<string, { measuring: MeasuredText; runStart: number }>;

/** One attempt of a measuring step: what `textMeasureOf` makes for the machine. */
export type TextMeasure = NonNullable<CheckRunnerOptions['textMeasure']>;

/** The check runner, the checks of a tree it runs a check step's through, and a tree's tests. */
export type CheckRunner = BrewerRunner & { checkTree: CheckTree; testRun: TestRun };

export function createCheckRunner(options: CheckRunnerOptions): CheckRunner {
  const { state, checks, exec, clock, platform = process.platform } = options;
  const reports = options.reports ?? fileReports;
  const env = checksEnv(options.env, platform);
  // The attempts it runs, by key, with when they started: their progress for the heartbeat.
  const running = new Map<string, AttemptProgress>();
  const testReportsOf = moduleReports({
    reports,
    find: options.testMap?.reports ?? reportPaths,
    isFolder: options.testMap?.isFolder ?? folderAt,
  });
  const { namingFailing, namedTestsRead, mergedNaming } = createFailingNames({
    ...options,
    testReportsOf,
  });
  const uncovered = createUncoveredCheck({ ...options, platform, testReportsOf });
  const namedTestsSince = createNamesSince({ ...options, platform, testReportsOf });

  /** What one run of `check` read on this platform. */
  const readingIn = (check: Extract<PlannedCheck, { kind: 'run' }>, result: TimedRun) =>
    readingOn(check, result, checksRunUnsandboxed(platform));

  /** Runs one check in the worktree through the checks' process runner, its sandbox. */
  const runCheck = (
    check: Extract<PlannedCheck, { kind: 'run' }>,
    worktree: TreeIn,
    deadlineAt: string,
    signal: AbortSignal,
  ): Promise<TimedRun> =>
    runLine(exec, check.command, {
      cwd: worktree.path,
      env,
      deadlineAt,
      now: clock,
      signal,
      settleMs: check.settleMs,
    });

  /**
   * The repository's setup running, or undefined when it has none: then nothing is awaited, so
   * the first check starts at once, before the engine could stop the attempt.
   */
  const prepare = (
    worktree: TreeIn,
    deadlineAt: string,
    signal: AbortSignal,
  ): Promise<GravityReading[]> | undefined => {
    const found = options.setup?.of(worktree.repo);
    if (options.setup === undefined || found === undefined) return undefined;
    const run = { cwd: worktree.path, env, deadlineAt, now: clock, signal };
    return runSetup(options.setup.exec, setupRunOf(found, platform), run).then((read) => [read]);
  };

  /**
   * Where the batch's change starts: the base merged on the line to the worktree's branch, which
   * holds the merge made after the attempt's start commit, else the batch's start.
   */
  const baseOf = async (batch: Batch, worktree: WorktreeRef): Promise<string | undefined> =>
    (await mergedBaseOnLine(state(), batch.id, {
      head: `refs/heads/${worktree.branch}`,
      // The clone is looked up when a merge needs git's answer, never before.
      isAncestor: (commit, of) =>
        isAncestorIn(options.git, options.clone(worktree.repo))(commit, of),
    })) ?? startOf(batch, worktree);

  /**
   * The tree the attempt before `ref` passed, when it is on the line to the worktree's branch: where
   * a later green's change starts. Without such a tree nothing is awaited, so the first check
   * starts before the engine could stop the attempt.
   */
  const passedTree = (
    batch: Batch,
    { stepId, attempt }: AttemptRef,
    worktree: WorktreeRef,
  ): Promise<string | undefined> | undefined => {
    const tree = passedTreeBefore(state(), batch, stepId, attempt);
    if (tree === undefined) return undefined;
    const onLine = isAncestorIn(options.git, options.clone(worktree.repo));
    return onLine(tree, `refs/heads/${worktree.branch}`).then((is) => (is ? tree : undefined));
  };

  /** Where the batch started in the worktree's repository. */
  const startOf = (batch: Batch, worktree: WorktreeRef): string | undefined =>
    batch.starts?.[worktree.repo.toLowerCase()]?.commit;

  /**
   * Whether the survey's tip holds the map where the batch started with another docs part only.
   * Compared with the batch's start, so a module an earlier survey round changed counts too.
   */
  const surveyedDocsOnly = async (
    batch: Batch,
    worktree: WorktreeRef,
    signal: AbortSignal,
  ): Promise<boolean> => {
    const { testMap } = options;
    const start = startOf(batch, worktree);
    if (testMap === undefined || start === undefined) return false;
    const before = await testMap.at(worktree.repo, start, signal);
    const proposed = await testMap.at(worktree.repo, checkedTip(worktree), signal);
    return onlyDocsChanged(before, proposed);
  };

  /**
   * The checks `refs` of the merged tree of an open pull request in `worktree`, the repository's
   * setup first.
   */
  const checkTree: CheckTree = async (refs, worktree, deadlineAt, signal, merged) => {
    const end = await checksOf(refs, worktree, deadlineAt, signal, { mergedTree: true });
    return mergedNaming(end, worktree, merged, signal);
  };

  /**
   * The checks `refs` of the tree, before any naming. A check step's `base` runs testChanged in
   * place of the test, `merged` the base its tip holds, and its `kinds` right after it; a scratch
   * tree's run may run its own `testLine`; a `mergedTree` run takes the
   * repository's `testMerged` when it has one, since nothing reads the coverage of that run.
   */
  const checksOf = async (
    refs: readonly CheckRef[],
    worktree: TreeIn,
    deadlineAt: string,
    signal: AbortSignal,
    {
      base,
      merged,
      mergedTree = false,
      testLine: ownLine,
      kinds = [],
      goOn = false,
      settleMs,
    }: {
      readonly base?: string | undefined;
      readonly merged?: string | undefined;
      readonly mergedTree?: boolean;
      readonly goOn?: boolean;
      /** The settle time of a started app: each command of the step is a start, read by its rule. */
      readonly settleMs?: number | undefined;
      readonly testLine?: string | undefined;
      readonly kinds?: readonly KindRun[];
    } = {},
  ): Promise<AttemptEnd> => {
    let repository = NO_CHECKS;
    const named = refs.find((check) => typeof check === 'string');
    if (named !== undefined) {
      const found = options.repositoryChecks(worktree.repo);
      if (found === undefined) {
        return blocked(
          'environment',
          `foedrum.jsonc lists no checks of ${worktree.repo} for the check "${named}"`,
        );
      }
      repository = found;
    }
    const testLine =
      mergedTree && repository.testMerged !== undefined
        ? commandLine(repository.testMerged, platform)
        : ownLine;
    const planned = planChecks(refs, repository, platform, base, merged)
      .flatMap((check) => {
        if (check.kind !== 'run' || check.check !== 'test') return [check];
        return [
          testLine === undefined ? check : { ...check, command: testLine },
          ...kinds.map((kind) => kind.check),
        ];
      })
      .map((check) =>
        check.kind === 'run' && settleMs !== undefined ? { ...check, settleMs } : check,
      );
    const preparing = planned.some((check) => check.kind === 'run')
      ? prepare(worktree, deadlineAt, signal)
      : undefined;
    const before = preparing === undefined ? [] : await preparing;
    if (!before.every(passed)) return { ending: settleReadings(before), readings: before };
    const readings: GravityReading[] = [...before];
    // A step that goes on past a failed check is read by Tasters, who take every failure as a
    // fact: only the engine's stop ends it.
    const halts = (reading: GravityReading): boolean =>
      !passed(reading) && (!goOn || (reading.result === 'killed' && reading.killed === 'stopped'));
    for (const check of planned) {
      if (check.kind === 'skip') {
        readings.push({ result: 'skipped', check: check.check });
        continue;
      }
      const ran = await runCheck(check, worktree, deadlineAt, signal);
      const reading = readingIn(check, ran);
      readings.push(reading);
      if (halts(reading)) break;
    }
    return { ending: settleReadings(readings.filter(halts)), readings };
  };

  /**
   * The test check in a scratch tree. Every report path is cleared first, so
   * a report the commit holds never stands for the run's; a TRX report is left unread, since
   * Foedrum has no TRX reader.
   */
  const testRun: TestRun = async (tree, modules, deadlineAt, signal, scope) => {
    const read = modules.filter(({ module }) => module.testReport.format !== 'trx');
    const patterns = read.map(({ module }) => module.testReport.path);
    const find = options.testMap?.reports ?? reportPaths;
    const unclear =
      patterns.map(unclearable).find((reason) => reason !== undefined) ??
      (await clearReportPaths(patterns, tree.path, find, reports.clear));
    if (unclear !== undefined) {
      return { kind: 'unrun', why: `the test reports cannot be cleared: ${unclear}` };
    }
    const testFiles = options.repositoryChecks(tree.repo)?.testFiles;
    const files = testFiles === undefined ? undefined : scope?.files;
    const testLine =
      testFiles === undefined || files === undefined
        ? undefined
        : testFilesLine(testFiles, platform, files);
    const end = await checksOf(['test'], tree, deadlineAt, signal, { testLine });
    const readings = end.readings ?? [];
    const reading = readings.find((each) => each.check === 'test');
    if (reading === undefined) {
      const why = end.ending.kind === 'blocked' ? end.ending.summary : 'the test check did not run';
      const setup = readings.find((each) => !passed(each));
      return {
        kind: 'unrun',
        why: setup === undefined ? why : `the repository's setup did not pass: ${setup.result}`,
      };
    }
    const wrote: MappedReport[] = [];
    for (const { module } of read) {
      const found = testReportsOf(module, tree);
      if ('stuck' in found) return { kind: 'unrun', why: found.stuck };
      if ('failed' in found) return { kind: 'unrun', why: found.failed };
      wrote.push(...found.reports);
    }
    return { kind: 'ran', reading, reports: wrote, ...(files === undefined ? {} : { files }) };
  };

  const sentBack: SentBack = options.sentBack ?? new Map();

  /** One attempt of a measuring step: no command of the repository's runs. */
  const measure = async (
    batch: Batch,
    stepId: string,
    worktree: WorktreeRef,
    signal: AbortSignal,
  ): Promise<AttemptEnd> => {
    if (options.textMeasure === undefined) {
      return blocked(
        'environment',
        'this Foedrum has no tasting comparison wired to measure text a model reads with',
      );
    }
    const runStart = batch.runStarts?.[stepId] ?? 1;
    const kept = sentBack.get(batch.id);
    const { ending, measuring, next } = await options.textMeasure(
      worktree,
      kept?.runStart === runStart ? kept.measuring : undefined,
      signal,
      await baseOf(batch, worktree),
      batch.id,
      batch.recipe?.name,
    );
    if (next !== undefined) {
      sentBack.set(batch.id, { measuring: next, runStart });
    } else if (measuring !== undefined || kept?.runStart !== runStart) {
      sentBack.delete(batch.id);
    }
    return { ending };
  };

  const { proveRed } = createMappedProof({
    ...options,
    platform,
    reports,
    testReportsOf,
    readingIn,
    runCheck,
    prepare,
    ...(options.tree === undefined ? {} : { scratch: { tree: options.tree, testRun } }),
  });

  const run = async (ref: AttemptRef, signal: AbortSignal): Promise<AttemptEnd> => {
    const { batchId, stepId, attempt } = ref;
    const batch = state().batches.get(batchId);
    const current = batch?.steps.get(stepId)?.attempts.get(attempt);
    const worktree = current?.phase === 'started' ? current.worktree : undefined;
    if (batch === undefined || current === undefined || worktree === undefined) {
      return blocked(
        'environment',
        `attempt ${stepId}#${attempt} of batch ${batchId} has no worktree to read`,
      );
    }
    const recipe = batch.recipe?.name ?? '';
    const asked = askedOf(state(), batchId, options.repositories);
    const refs = checks.find(recipe, stepId, asked);
    if (refs === undefined)
      return blocked('divergence', `recipe ${recipe} has no check step ${stepId}`);
    // A claimed pull request's head is a stranger's code: its setup and checks run only where an OS
    // sandbox holds them, and a failed check is read, never a stop. The test map and the reports
    // of a stranger's tree judge nothing, so none is read, and a red proof, which needs them, is
    // refused rather than read as a pass.
    if (batch.claimedPullRequest !== undefined) {
      if (checks.proves(recipe, stepId, asked) !== undefined) {
        return blocked(
          'environment',
          `step ${stepId} of recipe ${recipe} is a red proof, which a claimed pull request's batch cannot run: brew it with the ${options.pullRequestRecipe ?? PULL_REQUEST_RECIPE} recipe`,
        );
      }
      const windows = checksRunUnsandboxed(platform);
      if (windows || options.sandbox !== true) {
        const where = windows ? 'on native Windows' : 'at the permissions-only level';
        return blocked(
          'environment',
          `the head of a claimed pull request is a stranger's code and nothing sandboxes it ${where}: serve it on Linux or macOS at the sandboxed level`,
        );
      }
      if (checks.runsSystem?.(recipe, stepId, asked) === true) {
        const system = options.systemRun?.(worktree.repo) ?? DEFAULT_SYSTEM_RUN;
        const line = 'start' in system ? system.start : system.command;
        const settle = 'start' in system ? { settleMs: durationMs(system.settle) } : {};
        const command = typeof line === 'string' ? { run: line } : line;
        return checksOf([command], worktree, current.deadlineAt, signal, { goOn: true, ...settle });
      }
      return checksOf(refs, worktree, current.deadlineAt, signal, { goOn: true });
    }
    if (checks.measures?.(recipe, stepId, asked) === true) {
      return measure(batch, stepId, worktree, signal);
    }
    const of = checks.proves(recipe, stepId, asked);
    // A survey's check reads the map the survey proposed against one run: none when the survey
    // found the map fresh, or kept by the Brewery, or changed its docs part only.
    const survey = checks.surveys?.(recipe, stepId, asked);
    if (
      survey !== undefined &&
      (surveyNeedsNoRun(batch, survey.of) || (await surveyedDocsOnly(batch, worktree, signal)))
    ) {
      return { ending: { kind: 'succeeded', output: null } };
    }
    // Without maps, a merge or a passing green's tree, nothing is awaited, so the first check
    // starts before the engine could stop the attempt.
    const reads = options.testMap !== undefined && (of !== undefined || refs.includes('test'));
    // The merged base, asked of git once for the attempt, by whichever reader needs it first.
    let merged: Promise<string | undefined> | undefined;
    const baseOnce: BaseOnce = () => (merged ??= baseOf(batch, worktree));
    const fresh = reads ? await manifests(worktree, signal, baseOnce) : {};
    if ('end' in fresh) {
      return survey === undefined ? fresh.end : agreed(batch, ref, worktree, survey, fresh.end);
    }
    // Reports an earlier run left are cleared, so none stands for this run's or adds its hits.
    const maps =
      of === undefined && options.testMap !== undefined && refs.includes('test')
        ? await stepMapsOf(worktree, signal, baseOnce, fresh.tip)
        : undefined;
    const kinds = maps === undefined ? { runs: [] } : await plannedKinds(worktree, maps, signal);
    if ('blocked' in kinds) return blocked('environment', kinds.blocked);
    if ('failed' in kinds) {
      return { ending: { kind: 'failed', retryable: false, reason: kinds.failed } };
    }
    if (maps !== undefined) {
      for (const [report, path] of [
        ['a coverage report', coveragePath],
        ['a coverage report of a test kind', kindCoveragePath],
        ['a test report', testReportPath],
      ] as const) {
        const paths = pathsOf(maps, path);
        const why =
          paths.map(unclearable).find((reason) => reason !== undefined) ??
          (await clearReportPaths(
            paths,
            worktree.path,
            options.testMap?.reports ?? reportPaths,
            reports.clear,
          ));
        if (why !== undefined) {
          return blocked('environment', `${report} of the test map cannot be cleared: ${why}`);
        }
      }
    }
    // A survey's check reads every module's report, so it runs the full test. Git is asked only
    // for a passing green's tree or a recorded merge, so a batch that merged nothing awaits nothing.
    const passing =
      of !== undefined || survey !== undefined ? undefined : passedTree(batch, ref, worktree);
    const since = passing === undefined ? undefined : await passing;
    // The base the tip holds: testChanged's {merged}, from which a change since the passing green's
    // tree leaves out the files only main changed.
    const held =
      of !== undefined || survey !== undefined
        ? undefined
        : mergedBase(state(), batch.id) === undefined
          ? startOf(batch, worktree)
          : await baseOnce();
    const base = since ?? held;
    const end =
      of !== undefined
        ? await proveRed(batch, ref, worktree, current.deadlineAt, of, signal, baseOnce)
        : await checksOf(refs, worktree, current.deadlineAt, signal, {
            base,
            merged: held,
            kinds: kinds.runs,
          });
    const judged = await afterRun(
      worktree,
      end,
      fresh,
      maps,
      signal,
      baseOnce,
      survey !== undefined,
      since,
    );
    if (survey !== undefined) return agreed(batch, ref, worktree, survey, judged);
    // A kind's run names no tests, so a step that ran one says nothing of the tests named.
    if (maps === undefined || kinds.runs.length > 0) return judged;
    // A run narrowed to the change since the passing green's tree compares the names of the test
    // files it ran, and the earlier green's record of the rest stands.
    return since !== undefined && ranChanged(end)
      ? namedTestsSince(batch, judged, worktree, maps, signal)
      : namedTestsRead(batch, judged, worktree, maps);
  };

  const { manifests, staleByRun } = createStaleMap({
    ...options,
    platform,
    testReportsOf,
  });

  /**
   * `end` once the checks ran, judged by `afterTest`, with the test map recorded stale when it was
   * before the run or a passing run disagrees with it.
   */
  const afterRun = async (
    worktree: WorktreeRef,
    end: AttemptEnd,
    { tip, stale }: Fresh,
    read: StepMaps | undefined,
    signal: AbortSignal,
    baseOnce: BaseOnce,
    surveying: boolean,
    since?: string,
  ): Promise<AttemptEnd> => {
    const named = [...(stale?.named ?? [])];
    const kept = stale?.kept ?? options.testMap?.keptIn?.(worktree.repo) ?? 'repo';
    // A repository with no map has none to be stale by a run, and a run of testChanged, which may
    // leave a module's tests unrun, says nothing of the map.
    const changed = ranChanged(end);
    const byRun =
      tip?.kind === 'map' && !changed
        ? (modules: readonly EffectiveModule[]) => named.push(...staleByRun(worktree, modules))
        : undefined;
    const judged = await afterTest(worktree, end, read, signal, baseOnce, byRun, surveying, since);
    return withStale(judged, worktree.repo, kept, named);
  };

  /**
   * A check step's test maps, where the batch's change starts and at the attempt's branch, which
   * `tip` holds when the freshness read already read it.
   */
  const stepMapsOf = async (
    worktree: WorktreeRef,
    signal: AbortSignal,
    baseOnce: BaseOnce,
    tip?: MapRead,
  ): Promise<StepMaps | undefined> => {
    const { testMap } = options;
    if (testMap === undefined) return undefined;
    const { repo } = worktree;
    const base = await baseOnce();
    const before: MapRead =
      base === undefined ? { kind: 'none' } : await testMap.at(repo, base, signal);
    const after = tip ?? (await testMap.at(repo, checkedTip(worktree), signal));
    return { base, before, after };
  };

  /**
   * The runs of the test kinds the batch's change added test files of, or why the step ends; the
   * change is read only when the map or foedrum.jsonc names a kind.
   */
  const plannedKinds = async (
    worktree: WorktreeRef,
    { base, before, after }: StepMaps,
    signal: AbortSignal,
  ): Promise<ReturnType<typeof planKinds>> => {
    if (base === undefined || after.kind !== 'map') return { runs: [] };
    const { repo } = worktree;
    const modules = stepModules(before, after.map);
    const commands = options.repositoryChecks(repo)?.kinds;
    const listsKinds = modules.some(({ module }) => (module.kinds?.length ?? 0) > 0);
    if (commands === undefined && !listsKinds) return { runs: [] };
    const range = { from: base, to: checkedTip(worktree) };
    const diff = await readDiff(options.git, options.clone(repo), range, { signal });
    if ('error' in diff)
      return { blocked: `the change of the batch cannot be read: ${diff.error}` };
    return planKinds(modules, commands, platform, keptPaths(diff.files), foldsCase(platform));
  };

  /**
   * `end` judged once the test check passed: Stuck for a module only the batch's map lists that
   * wrote no report, then a check step's uncovered-line check. A module the base's map lists counts
   * as reached, as the base counts as green.
   */
  const afterTest = async (
    worktree: WorktreeRef,
    end: AttemptEnd,
    read: StepMaps | undefined,
    signal: AbortSignal,
    baseOnce: BaseOnce,
    reached?: (modules: readonly EffectiveModule[]) => void,
    /** A survey's check, which sends a module no line reaches back to the survey. */
    surveying = false,
    since?: string,
  ): Promise<AttemptEnd> => {
    const { testMap } = options;
    const test = end.readings?.find(
      (reading): reading is Extract<GravityReading, { result: 'exited' }> =>
        reading.result === 'exited' && reading.check === 'test',
    );
    // Only a passing run says a module no report came from was not reached, or that the map is
    // stale by it: a failing one may have stopped before it, so its own verdict stands and goes
    // along onFail.
    if (testMap === undefined || test === undefined) return end;
    if (test.exitCode !== 0)
      return read === undefined ? end : namingFailing(end, test, worktree, read);
    const { repo } = worktree;
    const ended = (ending: AttemptEnd['ending']): AttemptEnd => ({ ...end, ending });
    const stuck = (why: string): AttemptEnd => ended(blocked('environment', why).ending);
    const maps = read ?? (await stepMapsOf(worktree, signal, baseOnce));
    if (maps === undefined) return end;
    const { base, before, after } = maps;
    if (before.kind === 'unreadable') {
      return stuck(`the test map of ${repo} at ${base} cannot be read: ${before.reason}`);
    }
    // The batch's own map: the same tree reads the same, so the step's onFail route sends it back
    // to the brewer that broke it.
    if (after.kind === 'unreadable') {
      const reason = `the test map of ${repo} at ${checkedTip(worktree)} cannot be read: ${after.reason}`;
      return ended({ kind: 'failed', retryable: false, reason });
    }
    if (after.kind === 'none') return end;
    const modules = stepModules(before, after.map);
    const find = testMap.reports ?? reportPaths;
    // A run of testChanged may leave a new module's tests unrun: only a full run says it is
    // unreached.
    const changed = ranChanged(end);
    for (const { module, added } of modules) {
      if (!added || changed) continue;
      const { name, testReport } = module;
      const found = find(testReport.path, worktree.path);
      if ('refused' in found) {
        return stuck(`the test report of module "${name}" cannot be looked for: ${found.refused}`);
      }
      if (found.paths.length > 0) continue;
      if (surveying) {
        const reason = `module "${name}" wrote no test report at ${testReport.path}`;
        return ended({ kind: 'failed', retryable: false, reason });
      }
      const why = [
        `module "${name}" of the test map is new in this batch, and no confirmed line reaches it:`,
        `the test check wrote no test report at ${testReport.path};`,
        `make "checks"."test" of ${repo} in foedrum.jsonc, now "${test.command}", also run its tests,`,
        `whatever the tests before them give.`,
        `The test check's output ended: ${test.tail}`,
      ].join(' ');
      return stuck(why);
    }
    reached?.(modules);
    // A red proof reads no coverage, and a step another check failed or blocked keeps its ending.
    if (read === undefined || base === undefined || end.ending.kind !== 'succeeded') return end;
    return uncovered(end, worktree, { base, before, after: after.map }, signal, since);
  };

  return {
    start: ({ ref }) => {
      const key = attemptKey.encode(ref);
      const stop = new AbortController();
      running.set(key, { lastProgressAt: clock(), turnsWithoutProgress: 0 });
      const ended = run(ref, stop.signal).finally(() => running.delete(key));
      return { ended, stop: () => stop.abort() };
    },
    progress: (ref) => running.get(attemptKey.encode(ref)),
    checkTree,
    testRun,
  };
}
