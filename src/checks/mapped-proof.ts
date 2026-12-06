// The red proof in a repository with a test map (ADR 0274): the test maps at the batch's base and
// at the proven tip, the effective map's modules, every report path cleared, the test check run
// once (or, with the repository's testFiles, only the test files the step changed, ADR 0512), and
// each module's reports judged by the checks that read no test name. A batch with no map
// is refused before its first step (ADR 0297). No model.

import type { AttemptRef } from '../engine/attempt-key.ts';
import type { AttemptEnd } from '../engine/brewer-runner.ts';
import type { Batch } from '../engine/fold.ts';
import { MAX_REPORT_BYTES } from '../formats/test-report.ts';
import type { DiffFile } from '../formats/unified-diff.ts';
import { lastLine } from '../platform/errors.ts';
import { foldsCase } from '../platform/paths.ts';
import { realPath } from '../platform/real-path.ts';
import type { GravityReading, WorktreeRef } from '../schemas/events.ts';
import type { GaugeReport } from '../schemas/out-doc.ts';
import type { TestMap } from '../schemas/test-map.ts';
import type { CheckRunnerOptions, TreeIn } from './check-runner.ts';
import {
  blocked,
  commandLine,
  listable,
  NO_CHECKS,
  type PlannedCheck,
  passed,
  planChecks,
  settleReadings,
  shortCommand,
  testFilesLine,
  unlistable,
  withFailing,
} from './gravity.ts';
import type { BaseOnce } from './map-agreement.ts';
import {
  coveragePath,
  kindCoveragePath,
  type ModuleReports,
  type ReportFiles,
} from './module-reports.ts';
import { unreportedNames, unreportedRecord } from './named-tests.ts';
import {
  judgeMapped,
  type MappedReport,
  needsTestMap,
  roundAddsTest,
  type SentBackRound,
} from './red-proof.ts';
import type { TimedRun } from './setup.ts';
import {
  keptPaths,
  readDiff,
  readFilesAt,
  sentBackRound,
  stepCommits,
  stepTests,
} from './step-commits.ts';
import { type KindRun, namedTestFiles, planKinds } from './test-kinds.ts';
import {
  areaOf,
  clearReportPaths,
  type EffectiveModule,
  effectiveMap,
  kindFiles,
  type MapRead,
  reportPaths,
  unclearable,
} from './test-map.ts';

/** The test maps of a red proof's repository: none, or the base's and the batch's (ADR 0274). */
type Maps =
  | { kind: 'none' }
  | { kind: 'maps'; base?: { commit: string; map: TestMap }; batch?: TestMap };

/** A red proof of a check step: `proveRed` runs it for the step `of` proves. */
export interface MappedProof {
  proveRed: (
    batch: Batch,
    ref: AttemptRef,
    worktree: WorktreeRef,
    deadlineAt: string,
    of: string,
    signal: AbortSignal,
    baseOnce: BaseOnce,
  ) => Promise<AttemptEnd>;
}

/** What a red proof uses of the check runner: its options and how it runs a check and the setup. */
export interface MappedProofOptions
  extends Pick<CheckRunnerOptions, 'repositoryChecks' | 'git' | 'clone' | 'testMap' | 'cellarman'> {
  platform: NodeJS.Platform;
  reports: ReportFiles;
  testReportsOf: ModuleReports;
  /** What one run of `check` read on this platform (ADR 0076). */
  readingIn: (check: Extract<PlannedCheck, { kind: 'run' }>, result: TimedRun) => GravityReading;
  /** Runs one check in the worktree through the checks' process runner, its sandbox (ADR 0076). */
  runCheck: (
    check: Extract<PlannedCheck, { kind: 'run' }>,
    worktree: TreeIn,
    deadlineAt: string,
    signal: AbortSignal,
  ) => Promise<TimedRun>;
  /** The repository's setup running, or undefined when it has none. */
  prepare: (
    worktree: TreeIn,
    deadlineAt: string,
    signal: AbortSignal,
  ) => Promise<GravityReading[]> | undefined;
}

/**
 * A kind's run, which writes no test report, as a report: one failing test, named by its command
 * and holding its output, when the run did not exit with code 0 (ADR 0430).
 */
const kindReport = (
  command: string,
  { exitCode, tail }: Extract<GravityReading, { result: 'exited' }>,
): MappedReport => ({
  tests: exitCode === 0 ? [] : [{ name: command, result: 'failed', leaf: true, detail: tail }],
  other: '',
});

/** A line that says something: one with a letter or a digit, never only `});`. */
const telling = (line: string): boolean => /[\p{L}\p{N}]/u.test(line);

/**
 * Whether a round sent back removed a line the first round added to the same file (ADR 0474): it
 * may weaken the first round's red tests, so no waiver applies. Lines compare trimmed, and lines
 * with no letter or digit are left out.
 */
const rewritesFirstRound = (round: readonly DiffFile[], first: readonly DiffFile[]): boolean => {
  const addedIn = new Map<string, Set<string>>();
  for (const { newPath, added } of first) {
    if (newPath === undefined) continue;
    const lines = addedIn.get(newPath) ?? new Set<string>();
    for (const line of added) if (telling(line)) lines.add(line.trim());
    addedIn.set(newPath, lines);
  }
  return round.some(({ oldPath, removed }) => {
    const lines = oldPath === undefined ? undefined : addedIn.get(oldPath);
    return lines !== undefined && removed.some((line) => lines.has(line.trim()));
  });
};

export function createMappedProof(options: MappedProofOptions): MappedProof {
  const { git, clone, platform, reports, testReportsOf, readingIn, runCheck, prepare } = options;

  /**
   * The test maps of a red proof's repository at the batch's base and at the proven tip (ADR 0274),
   * or how the step ends: Stuck when the base's map cannot be read, failed for its onFail route
   * when the batch's own map cannot be, as after any test check.
   */
  const mapsOf = async (
    worktree: WorktreeRef,
    signal: AbortSignal,
    baseOnce: BaseOnce,
  ): Promise<Maps | AttemptEnd> => {
    const { testMap } = options;
    if (testMap === undefined) return { kind: 'none' };
    const { repo } = worktree;
    const base = await baseOnce();
    const before: MapRead =
      base === undefined ? { kind: 'none' } : await testMap.at(repo, base, signal);
    if (before.kind === 'unreadable') {
      const why = `the test map of ${repo} at ${base} cannot be read: ${before.reason}`;
      return blocked('environment', why);
    }
    const after = await testMap.at(repo, worktree.commit, signal);
    if (after.kind === 'unreadable') {
      const reason = `the test map of ${repo} at ${worktree.commit} cannot be read: ${after.reason}`;
      return { ending: { kind: 'failed', retryable: false, reason } };
    }
    if (before.kind === 'none' && after.kind === 'none') return { kind: 'none' };
    return {
      kind: 'maps',
      ...(before.kind === 'map' && base !== undefined
        ? { base: { commit: base, map: before.map } }
        : {}),
      ...(after.kind === 'map' ? { batch: after.map } : {}),
    };
  };

  /**
   * The modules of the effective map (ADR 0274): a base module drops out only when the batch
   * deleted every file the base had under its areas, so git lists the base's files only when the
   * batch deleted one. A TRX report, which Foedrum does not read, sticks the step before its run.
   */
  const modulesOf = async (
    maps: Extract<Maps, { kind: 'maps' }>,
    repo: string,
    tip: string,
    signal: AbortSignal,
  ): Promise<EffectiveModule[] | AttemptEnd> => {
    const files = { atBase: [] as string[], deleted: [] as string[] };
    if (maps.base !== undefined) {
      const { commit } = maps.base;
      const list = async (args: string[]): Promise<string[] | string> => {
        const options = { maxOutputBytes: MAX_REPORT_BYTES, signal };
        const result = await git(clone(repo), args, options);
        if (result.code === 0) return result.stdout.split('\0').filter((path) => path !== '');
        return lastLine(result.stderr) ?? `git exited with ${result.code}`;
      };
      const deleted = await list([
        'diff',
        '--name-only',
        '-z',
        '--no-renames',
        '--diff-filter=D',
        commit,
        tip,
      ]);
      if (typeof deleted === 'string') {
        return blocked(
          'environment',
          `the files deleted since ${commit} cannot be read: ${deleted}`,
        );
      }
      if (deleted.length > 0) {
        const atBase = await list(['ls-tree', '-r', '-z', '--name-only', commit]);
        if (typeof atBase === 'string') {
          return blocked('environment', `the files at ${commit} cannot be read: ${atBase}`);
        }
        files.atBase = atBase;
        files.deleted = deleted;
      }
    }
    const modules = effectiveMap(maps.base?.map, maps.batch, files, foldsCase(platform));
    const trx = modules.find(({ module }) => module.testReport.format === 'trx');
    if (trx !== undefined) {
      return blocked(
        'environment',
        `module "${trx.module.name}" of the test map writes a TRX test report, which Foedrum does not read yet: make its tests write JUnit XML to a file and name that file in the test map (ADR 0274)`,
      );
    }
    return modules;
  };

  /**
   * A red proof in a repository with a test map (ADR 0274): every report path of the map cleared,
   * the confirmed test line run once, and each module's report read where the map says, judged by
   * the five checks that read no test's name. A module the base lists that wrote no report is a
   * load error; one only the batch lists is left to the unreached rule after a passing run. A
   * files-only run (ADR 0512), which `only` gives as the names of the modules whose test files it
   * named, reads those modules' test reports and asks no coverage of it; with no `check` it ran no
   * test line, as only a test of a kind changed.
   */
  const proveMapped = async (
    modules: readonly EffectiveModule[],
    worktree: WorktreeRef,
    deadlineAt: string,
    of: string,
    signal: AbortSignal,
    check: Extract<PlannedCheck, { kind: 'run' }> | undefined,
    only: ReadonlySet<string> | undefined,
    kinds: readonly KindRun[],
    before: GravityReading[],
    diff: readonly DiffFile[],
    named: GaugeReport | undefined,
    sentBack: Omit<SentBackRound, 'addsTest'> | undefined,
  ): Promise<AttemptEnd> => {
    const find = options.testMap?.reports ?? reportPaths;
    const patterns = modules.flatMap(({ module }) => [
      module.testReport.path,
      ...coveragePath(module),
      ...kindCoveragePath(module),
    ]);
    // A report an earlier run left must never stand for this run's, nor merge its hits into it.
    const unclear =
      patterns.map(unclearable).find((reason) => reason !== undefined) ??
      (await clearReportPaths(patterns, worktree.path, find, reports.clear));
    if (unclear !== undefined) {
      // The setup ran: its reading, and its time on the receipt (ADR 0436), stays.
      const end = blocked(
        'environment',
        `the reports of the test map cannot be cleared: ${unclear}`,
      );
      return before.length === 0 ? end : { ...end, readings: before };
    }
    const reading =
      check === undefined
        ? undefined
        : readingIn(check, await runCheck(check, worktree, deadlineAt, signal));
    const readings = reading === undefined ? [...before] : [...before, reading];
    // A check that did not exit read no report: it ends as any check does (ADR 0069).
    if (reading !== undefined && reading.result !== 'exited') {
      return { ending: settleReadings(readings), readings };
    }
    const failed = (why: string): AttemptEnd => ({
      ending: {
        kind: 'failed',
        retryable: false,
        reason: `the red proof of step ${of} failed: ${why}`,
      },
      readings,
    });
    const stuck = (why: string): AttemptEnd => ({ ...blocked('environment', why), readings });
    const read: MappedReport[] = [];
    const unreported: string[] = [];
    // A kind's run writes no test report: it is read as one test that fails when the run does
    // (ADR 0430), a load error in its output found as in a report's text. A run that wrote no
    // coverage report ran no test, as a module's does (ADR 0274, ADR 0430).
    const kindReports: MappedReport[] = [];
    for (const { check: line, coverage } of kinds) {
      const ran = readingIn(line, await runCheck(line, worktree, deadlineAt, signal));
      readings.push(ran);
      if (ran.result !== 'exited') return { ending: settleReadings(readings), readings };
      kindReports.push(kindReport(line.command, ran));
      const wrote = find(coverage.path, worktree.path);
      if ('refused' in wrote) {
        return stuck(
          `the coverage report of "${shortCommand(line.command)}" cannot be looked for: ${wrote.refused}`,
        );
      }
      if (wrote.paths.length === 0) {
        unreported.push(
          `"${shortCommand(line.command)}" wrote no coverage report at ${coverage.path}`,
        );
      }
    }
    // Whether a module wrote nothing to read, or a kind ran whose tests no report names, so the
    // run says nothing of the tests named (ADR 0342, ADR 0430).
    let silent = kinds.length > 0 || check === undefined;
    for (const { module, added } of modules) {
      const { name, testReport } = module;
      // A module whose test files the files-only run did not name wrote nothing to read.
      if (only !== undefined && !only.has(name)) continue;
      const wrote = testReportsOf(module, worktree);
      if ('stuck' in wrote) return stuck(wrote.stuck);
      if ('failed' in wrote) return failed(wrote.failed);
      read.push(...wrote.reports);
      if (wrote.reports.length === 0) silent = true;
      // A module the batch added that wrote nothing may be one no confirmed line reaches (ADR 0280).
      if (added) continue;
      if (wrote.reports.length === 0)
        unreported.push(`module "${name}" wrote no test report at ${testReport.path}`);
      if (module.coverage === 'none' || only !== undefined) continue;
      const coverage = find(module.coverage.path, worktree.path);
      if ('refused' in coverage) {
        return stuck(
          `the coverage report of module "${name}" cannot be looked for: ${coverage.refused}`,
        );
      }
      if (coverage.paths.length === 0) {
        unreported.push(`module "${name}" wrote no coverage report at ${module.coverage.path}`);
      }
    }
    // The check's sandbox starts the run in the worktree's real path, where its runner writes
    // absolute paths when a link leads to the worktree (macOS's /tmp, a junction).
    const realRoot = (options.testMap?.realPath ?? realPath)(worktree.path);
    // Only a count in the reason, which a route input and the status comment quote (ADR 0342).
    const missing = named === undefined || silent ? undefined : unreportedNames(named, read);
    const total = named === undefined ? 0 : named.tests.length + named.regressionTests.length;
    const foldCase = foldsCase(platform);
    const judged = [...read, ...kindReports];
    const round =
      sentBack === undefined
        ? undefined
        : {
            ...sentBack,
            // A kind's run names no test: a round that changed a test file of a kind, even an older
            // one, is proven by the kind failing, never taken on trust (ADR 0430).
            addsTest:
              kindFiles(modules, keptPaths(sentBack.diff), foldCase).some(
                ({ files }) => files.length > 0,
              ) ||
              roundAddsTest(
                judged,
                sentBack.diff,
                worktree.path,
                foldCase,
                realRoot === worktree.path ? undefined : realRoot,
                (path) => areaOf(modules, path, foldCase)?.module,
              ),
          };
    const verdict = judgeMapped({
      reports: judged,
      unreported,
      diff,
      modules,
      root: worktree.path,
      ...(realRoot === worktree.path ? {} : { realRoot }),
      foldCase,
      ...(round === undefined ? {} : { round }),
      ...(missing === undefined || missing.length === 0 || check === undefined
        ? {}
        : {
            namedHint: `the run reports no test named as ${missing.length} of the ${total} tests step ${of} named, so "${shortCommand(check.command)}" may not run them`,
          }),
    });
    // The reading names the failing tests the reports name: its tail may hold none (#779).
    const readingsNamed = readings.map((each) =>
      each === reading ? withFailing(reading, read) : each,
    );
    if (!verdict.proven) return { ...failed(verdict.why), readings: readingsNamed };
    // A round proven by passing names the red tests that show the behaviour missing (ADR 0474).
    const output = verdict.shownBy === undefined ? null : { shownBy: [...verdict.shownBy] };
    return {
      ending: { kind: 'succeeded', output },
      readings: readingsNamed,
      ...(missing === undefined ? {} : { unreported: unreportedRecord(missing) }),
    };
  };

  /**
   * The round of step `of` its latest success ends, when a findings route or the Cellarman's
   * hand-over sent it back (ADR 0474, ADR 0528): its own change from where its worktree started to
   * `to`, which of those paths `base` holds or `whole`, the step's whole change, added, and the red
   * tests the first round named; undefined for any other round, without a base, or for a round that
   * removed a line the first round added, which may weaken its red tests. A change git cannot read
   * ends the step.
   */
  const sentBackOf = async (
    batch: Batch,
    of: string,
    to: string,
    whole: readonly DiffFile[],
    base: string | undefined,
    repo: string,
    signal: AbortSignal,
  ): Promise<Omit<SentBackRound, 'addsTest'> | AttemptEnd | undefined> => {
    const { cellarman } = options;
    if (base === undefined || cellarman === undefined) return undefined;
    const round = sentBackRound(batch, of, (id, scheduledUnder) => cellarman(scheduledUnder, id));
    if (round === undefined) return undefined;
    const changed = await readDiff(git, clone(repo), { from: round.from, to }, { signal });
    if ('error' in changed) {
      return blocked('environment', `the commits of step ${of} cannot be read: ${changed.error}`);
    }
    const firstChange = await readDiff(git, clone(repo), round.first, { signal });
    if ('error' in firstChange) {
      return blocked(
        'environment',
        `the commits of step ${of} cannot be read: ${firstChange.error}`,
      );
    }
    if (rewritesFirstRound(changed.files, firstChange.files)) return undefined;
    const atBase = await readFilesAt(git, clone(repo), base, signal);
    if ('error' in atBase) {
      return blocked('environment', `the files at ${base} cannot be read: ${atBase.error}`);
    }
    // A file the batch itself added is as much its own to update as one the base holds; an edit
    // names an old path, so it is not an addition.
    const files = new Set([
      ...atBase.files,
      ...whole.flatMap(({ oldPath, newPath }) =>
        oldPath === undefined && newPath !== undefined ? [newPath] : [],
      ),
    ]);
    const held = changed.files.flatMap(({ oldPath, newPath }) => {
      const path = newPath ?? oldPath;
      return path !== undefined && files.has(path) ? [path] : [];
    });
    return { diff: changed.files, held, redTests: round.redTests };
  };

  /**
   * A red proof: the test check's reading, then the reports the test map's modules wrote, judged
   * against what step `of` committed (ADR 0274).
   */
  const proveRed = async (
    batch: Batch,
    ref: AttemptRef,
    worktree: WorktreeRef,
    deadlineAt: string,
    of: string,
    signal: AbortSignal,
    baseOnce: BaseOnce,
  ): Promise<AttemptEnd> => {
    const recipe = batch.recipe?.name ?? '';
    // The red proof reads its modules' reports where the test map says, never a test's name
    // (ADR 0274); a batch with no map was refused before its first step (ADR 0297).
    const maps = await mapsOf(worktree, signal, baseOnce);
    if ('ending' in maps) return maps;
    if (maps.kind === 'none') {
      const kept = options.testMap?.keptIn?.(worktree.repo) ?? 'repo';
      return blocked('environment', needsTestMap(recipe, worktree.repo, kept));
    }
    const commits = stepCommits(batch, of);
    if (commits === undefined) {
      return blocked(
        'divergence',
        `step ${ref.stepId} proves the tests of step ${of}, which has no attempt that succeeded`,
      );
    }
    // In the clone, never by discovery in the worktree (#210).
    const diff = await readDiff(git, clone(worktree.repo), commits, { signal });
    if ('error' in diff) {
      return blocked('environment', `the commits of step ${of} cannot be read: ${diff.error}`);
    }
    const sentBack = await sentBackOf(
      batch,
      of,
      commits.to,
      diff.files,
      maps.base?.commit,
      worktree.repo,
      signal,
    );
    if (sentBack !== undefined && 'ending' in sentBack) return sentBack;
    const checks = options.repositoryChecks(worktree.repo) ?? NO_CHECKS;
    const [check] = planChecks(['test'], checks, platform);
    // foedrum.jsonc's schema gives every repository with a test report its test check.
    if (check?.kind !== 'run') {
      return blocked('environment', `foedrum.jsonc gives ${worktree.repo} no test check`);
    }
    const modules = await modulesOf(maps, worktree.repo, worktree.commit, signal);
    if ('ending' in modules) return modules;
    // A test of a kind the test check does not run is proven by the kind's own run (ADR 0430).
    const kinds = planKinds(
      modules,
      checks.kinds,
      platform,
      keptPaths(diff.files),
      foldsCase(platform),
    );
    if ('blocked' in kinds) return blocked('environment', kinds.blocked);
    if ('failed' in kinds) {
      const reason = `the red proof of step ${of} failed: ${kinds.failed}`;
      return { ending: { kind: 'failed', retryable: false, reason } };
    }
    // A repository with testFiles runs the test files the step changed, never the whole test check,
    // and no test line when it changed none but a kind's (ADR 0512).
    const { testFiles } = checks;
    const byModule =
      testFiles === undefined
        ? undefined
        : namedTestFiles(
            modules,
            keptPaths(diff.files),
            foldsCase(platform),
            commandLine(testFiles, platform),
          );
    const files = [...(byModule?.values() ?? [])].flat();
    const odd = files.find((file) => !listable(file));
    if (odd !== undefined) {
      const reason = `the red proof of step ${of} failed: ${unlistable(odd)}`;
      return { ending: { kind: 'failed', retryable: false, reason } };
    }
    const testLine =
      testFiles === undefined
        ? check
        : files.length === 0
          ? undefined
          : { ...check, command: testFilesLine(testFiles, platform, files) };
    // The repository's setup once nothing else blocks the run, so the run finds what it
    // installed (ADR 0140).
    const preparing = prepare(worktree, deadlineAt, signal);
    const before = preparing === undefined ? [] : await preparing;
    if (!before.every(passed)) return { ending: settleReadings(before), readings: before };
    const named = stepTests(batch, of);
    return proveMapped(
      modules,
      worktree,
      deadlineAt,
      of,
      signal,
      testLine,
      byModule === undefined ? undefined : new Set(byModule.keys()),
      kinds.runs,
      before,
      diff.files,
      named,
      sentBack,
    );
  };

  return { proveRed };
}
