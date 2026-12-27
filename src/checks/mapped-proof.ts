// The red proof's shell: runs the proven step's tests and hands each test map module's reports to
// red-proof.ts, which reads no test name. No model. The rules are
// docs/design/checks/red-proof.md's.

import type { AttemptRef } from '../engine/attempt-key.ts';
import type { AttemptEnd } from '../engine/brewer-runner.ts';
import type { Batch } from '../engine/fold.ts';
import { askedOf } from '../engine/shelf.ts';
import { survivorText } from '../engine/survivors.ts';
import { isAbsolutePath } from '../formats/coverage-report.ts';
import { MAX_REPORT_BYTES, type ReportedTest, testPath } from '../formats/test-report.ts';
import type { DiffFile } from '../formats/unified-diff.ts';
import { lastLine, messageOf } from '../platform/errors.ts';
import { foldsCase } from '../platform/paths.ts';
import { realPath } from '../platform/real-path.ts';
import {
  type GravityReading,
  MAX_MUTANT_TEXT,
  type MutantRecord,
  type WorktreeRef,
} from '../schemas/events.ts';
import type { GaugeReport } from '../schemas/out-doc.ts';
import type { TestMap } from '../schemas/test-map.ts';
import { isAncestorIn } from '../workspace/clone-git.ts';
import type { CommitTree } from '../workspace/merge-tree-git.ts';
import type { CheckRunnerOptions, TestRun, TreeIn } from './check-runner.ts';
import { classnameFiles, type Places, placedByClassname, withoutOlder } from './classname-files.ts';
import {
  blocked,
  commandLine,
  keptName,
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
import { DEADLINE_MARGIN_MS, lineEdit, READ_MS, runInTree, unmutatedRuns } from './mutant-run.ts';
import { unreportedNames, unreportedRecord } from './named-tests.ts';
import {
  addedByNoLine,
  addsToTest,
  changeAt,
  declaredIn,
  declaresMoreTests,
  failuresOf,
  inTestAreas,
  isLooseHelper,
  judgeMapped,
  lineOutsideTests,
  type MappedReport,
  mayStandIn,
  type PlacedTest,
  type RoundKills,
  type SentBackRound,
  sightedIn,
  testFileOf,
  testsAddedBy,
  testsOf,
  unplacedTests,
  withoutRoots,
} from './red-proof.ts';
import type { TimedRun } from './setup.ts';
import {
  type CommitRange,
  dismissedSurvivorsSentBack,
  keptPaths,
  type Rounds,
  readDiff,
  readFileAt,
  readFileIfHeld,
  readFilesAt,
  readLoadable,
  sentBackRound,
  sentFromCellarman,
  spanOf,
  startedOnCode,
  stepCommits,
  stepTests,
  survivorsSentBack,
  withMergeAdditions,
} from './step-commits.ts';
import { type KindRun, namedTestFiles, planKinds } from './test-kinds.ts';
import {
  areaOf,
  clearReportPaths,
  type EffectiveModule,
  effectiveMap,
  kindFiles,
  type MapRead,
  needsTestMap,
  reportPaths,
  unclearable,
} from './test-map.ts';
import { readStepOwn } from './tests-guard.ts';

/** The test maps of a red proof's repository: none, or the base's and the batch's. */
type Maps =
  { kind: 'none' } | { kind: 'maps'; base?: { commit: string; map: TestMap }; batch?: TestMap };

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
  extends Pick<CheckRunnerOptions, 'repositoryChecks' | 'git' | 'clone' | 'testMap' | 'cellarman'>,
    Partial<Pick<CheckRunnerOptions, 'state' | 'testsTaster' | 'repositories'>> {
  /** Default the system clock. */
  clock?: () => Date;
  platform: NodeJS.Platform;
  reports: ReportFiles;
  testReportsOf: ModuleReports;
  /** Where a survivor's edit is applied and the test check run; without it no survivor is run. */
  scratch?: { tree: (repo: string) => CommitTree; testRun: TestRun };
  /** What one run of `check` read on this platform. */
  readingIn: (check: Extract<PlannedCheck, { kind: 'run' }>, result: TimedRun) => GravityReading;
  /** Runs one check in the worktree through the checks' process runner, its sandbox. */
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

/** A kind's run, which writes no test report, as a report: one test that fails when the run does. */
const kindReport = (
  command: string,
  { exitCode, tail }: Extract<GravityReading, { result: 'exited' }>,
): MappedReport => ({
  tests: exitCode === 0 ? [] : [{ name: command, result: 'failed', leaf: true, detail: tail }],
  other: '',
});

/** A line that says something: one with a letter or a digit, never only `});`. */
const telling = (line: string): boolean => /[\p{L}\p{N}]/u.test(line);

/** The lines the first round added that say something, trimmed, by the file it added them to. */
const linesAddedBy = (first: readonly DiffFile[]): Map<string, Set<string>> => {
  const addedIn = new Map<string, Set<string>>();
  for (const { newPath, added } of first) {
    if (newPath === undefined) continue;
    const lines = addedIn.get(newPath) ?? new Set<string>();
    for (const line of added) if (telling(line)) lines.add(line.trim());
    addedIn.set(newPath, lines);
  }
  return addedIn;
};

/**
 * Which of the lines `file`'s change removed are lines of `addedIn`, by their index in `removed`. A
 * round that removes one may weaken the first round's red tests.
 */
const removedOf = (
  { oldPath, removed }: DiffFile,
  addedIn: ReadonlyMap<string, ReadonlySet<string>>,
): number[] => {
  const lines = oldPath === undefined ? undefined : addedIn.get(oldPath);
  return removed.flatMap((line, at) => (lines?.has(line.trim()) === true ? [at] : []));
};

/** The paths of the files `diff` adds: an edit names an older path, so it is not an addition. */
const addedPaths = (diff: readonly DiffFile[]): string[] =>
  diff.flatMap(({ oldPath, newPath }) =>
    oldPath === undefined && newPath !== undefined ? [newPath] : [],
  );

/**
 * A sent-back round before its tests are judged: where its worktree started, its change, and the
 * survivors a mutant step's findings route sent it back for.
 */
type StartedRound = {
  from: string;
  /** Every file at `from`. */
  startFiles: readonly string[];
  /** The commits `diff` reads. */
  ranges: readonly CommitRange[];
  /** The lines the first round added (`linesAddedBy`), and whether the round removed one. */
  firstLines: ReadonlyMap<string, ReadonlySet<string>>;
  rewrites: boolean;
  corrects: boolean;
  /** Whether the Taster of the tests, which reads the round next, sent it back on code. */
  tasted: boolean;
  survivors: readonly MutantRecord[];
} & Omit<SentBackRound, 'addsTest' | 'kills'>;

/** What one mapped red proof is of, what it runs, and where and until when. */
interface Proof {
  /** The modules of the effective map. */
  modules: readonly EffectiveModule[];
  worktree: WorktreeRef;
  deadlineAt: string;
  /** The step whose tests are proven. */
  of: string;
  signal: AbortSignal;
  /** The test line; none when only a kind's tests changed. */
  check: Extract<PlannedCheck, { kind: 'run' }> | undefined;
  /** The modules a files-only run named test files of, the only ones whose reports are read. */
  only: ReadonlySet<string> | undefined;
  kinds: readonly KindRun[];
  /** The setup's readings. */
  before: readonly GravityReading[];
  /** What step `of` committed. */
  diff: readonly DiffFile[];
  /** The tests step `of` named. */
  named: GaugeReport | undefined;
  sentBack: StartedRound | undefined;
  /** The test files a files-only run names. */
  testFiles: readonly string[];
}

/** How a proof ends early, with the readings of what ran before. */
interface Ends {
  failed: (why: string) => AttemptEnd;
  stuck: (why: string) => AttemptEnd;
  cancelled: () => AttemptEnd;
}

/** The ends of the proof of step `of`, each holding `readings` as they are when it ends. */
const endsOf = (of: string, readings: GravityReading[]): Ends => ({
  failed: (why) => ({
    ending: {
      kind: 'failed',
      retryable: false,
      reason: `the red proof of step ${of} failed: ${why}`,
    },
    readings,
  }),
  stuck: (why) => ({ ...blocked('environment', why), readings }),
  cancelled: () => ({ ending: { kind: 'cancelled' }, readings }),
});

/** The test line's reading, none when there is no line, and every reading so far. */
interface TestLineRun {
  reading: GravityReading | undefined;
  readings: GravityReading[];
}

/** What the kinds' runs say, and which wrote no coverage report. */
interface KindReports {
  kindReports: MappedReport[];
  unreported: string[];
}

/** The modules' reports, which modules wrote none, and whether the run is silent on a test. */
interface ModuleRead {
  read: MappedReport[];
  unreported: string[];
  silent: boolean;
}

/** The reports without the run's folders, and the files they place their tests in. */
interface Placed {
  judged: MappedReport[];
  places: Places;
  roots: string[];
  realRoot: string;
  /** Whether a round sent back for survivors has yet to kill one. */
  owesKills: boolean;
}

/** The files read as they were at a round's start, and their texts. */
interface StartTexts {
  texts: readonly string[];
  paths: ReadonlySet<string>;
  /** The lines a merge of the base midway removed from `paths`. */
  mergedAway: readonly string[];
}

/** The tests a sent-back round added, and whether it changed a kind's. */
interface RoundTests {
  added: string[];
  changesKind: boolean;
}

/** The kills a round is judged by, and the survivors it leaves to the follow-up. */
interface Killed {
  kills: RoundKills | undefined;
  survivorsLeft: MutantRecord[];
}

/** What the verdict is ruled on: what the earlier steps of the proof read and found. */
interface Judged extends Pick<ModuleRead, 'read' | 'silent' | 'unreported'> {
  run: TestLineRun;
  placed: Placed;
  /** The sent-back round `judgeMapped` is given, if any. */
  round: SentBackRound | undefined;
  survivorsLeft: MutantRecord[];
  ends: Ends;
}

/** The most survivors a refusal names. */
const MOST_NAMED_SURVIVORS = 5;

/** `places` with each file under `root`: a path from the root would also match by its end. */
const placedUnder = (places: Places, root: string): Places =>
  new Map([...places].map(([key, file]) => [key, `${root}/${file}`]));

export function createMappedProof(options: MappedProofOptions): MappedProof {
  const {
    state,
    git,
    clone,
    clock = () => new Date(),
    platform,
    reports,
    testReportsOf,
    readingIn,
    runCheck,
    prepare,
    scratch,
  } = options;
  const realPathOf = options.testMap?.realPath ?? realPath;
  const find = options.testMap?.reports ?? reportPaths;
  const foldCase = foldsCase(platform);
  const isTestFile = (modules: readonly EffectiveModule[], path: string): boolean =>
    areaOf(modules, path, foldCase)?.area === 'tests';
  const moduleIn =
    (modules: readonly EffectiveModule[]) =>
    (path: string): string | undefined =>
      areaOf(modules, path, foldCase)?.module;

  /**
   * The test maps at the batch's base and at the proven tip, or how the step ends: an unreadable
   * map of the base sticks it, one of the batch fails it back, as after any test check.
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
   * The modules of the effective map. A base module drops out only when the batch deleted every
   * file under its areas, so git lists the base's files only when the batch deleted one.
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
    const modules = effectiveMap(maps.base?.map, maps.batch, files, foldCase);
    const trx = modules.find(({ module }) => module.testReport.format === 'trx');
    if (trx !== undefined) {
      return blocked(
        'environment',
        `module "${trx.module.name}" of the test map writes a TRX test report, which Foedrum does not read yet: make its tests write JUnit XML to a file and name that file in the test map`,
      );
    }
    return modules;
  };

  /**
   * The paths of the tests that `counts` takes and that fail when a survivor's edit is applied in a
   * scratch tree of the worktree's commit, over all `survivors`, with the survivors no run could
   * judge and those none of the tests killed. Each test found is kept in `caught` by its path and
   * place, so namesakes in two files are both kept, and a run's report is placed by `places`. A
   * survivor recorded with no edit kills nothing. A run ends by its own limit, three times an
   * unmutated run in a scratch tree of the same commit, making the tree included, as a mutant's does
   * in Brett's: it kills, and no report says which test hung, so it kills every new test. A run that
   * ended any other way than exiting (unstarted, signaled, too much output) leaves its survivor
   * unjudged. Nothing is run once the attempt is stopped.
   */
  const killedSurvivors = async (
    survivors: readonly MutantRecord[],
    added: readonly string[],
    counts: (test: PlacedTest, roots: readonly string[]) => boolean,
    worktree: WorktreeRef,
    modules: readonly EffectiveModule[],
    {
      deadlineAt,
      testFiles,
      signal,
      places,
      caught,
    }: {
      deadlineAt: string;
      testFiles: readonly string[];
      signal: AbortSignal;
      places: Places;
      caught: Map<string, ReportedTest>;
    },
  ): Promise<{ killing: string[]; unjudged: string[]; left: MutantRecord[] }> => {
    const killing = new Set<string>();
    const killed = new Set<MutantRecord>();
    const unjudged: string[] = [];
    if (scratch === undefined) return { killing: [], unjudged, left: [...survivors] };
    const { tree, testRun } = scratch;
    const { repo, commit } = worktree;
    // No run starts after the step's last start, so the attempt ends by its deadline.
    const lastEnd = Date.parse(deadlineAt) - DEADLINE_MARGIN_MS;
    // Where the latest run's tree was, which its report's absolute paths start at.
    let roots: string[] = [];
    const notedRun: TestRun = (at, ...rest) => {
      roots = [at.path, realPathOf(at.path)];
      return testRun(at, ...rest);
    };
    const where = { scratch: tree(repo), testRun: notedRun, repo, commit, modules, signal };
    const unmutated = unmutatedRuns(
      (files) => runInTree(where, lastEnd, undefined, files),
      clock,
      lastEnd,
    );
    for (const survivor of survivors) {
      if (signal.aborted) break;
      const { file, line, original, replacement } = survivor;
      if (original === undefined || replacement === undefined) continue;
      const left = (why: string) =>
        unjudged.push(keptName(`${survivorText(survivor)}: ${why}`, MAX_MUTANT_TEXT));
      const edit = lineEdit({ file, line, original, replacement });
      // The event keeps a survivor's edit squeezed and cut, so a line with runs of spaces or past the
      // cut no longer matches: that is no verdict of the tests, and no run is spent on it.
      const text = await readFileAt(git, clone(repo), commit, file, { signal, timeoutMs: READ_MS });
      if ('text' in text) {
        try {
          edit.rewrite(text.text);
        } catch (error) {
          left(`its edit cannot be applied again: ${messageOf(error)}`);
          continue;
        }
      }
      if (clock().getTime() >= lastEnd) {
        left("the step's deadline came before it could run");
        continue;
      }
      const { budget } = await unmutated(testFiles);
      const until = Math.min(lastEnd, clock().getTime() + budget);
      const run = await runInTree(where, until, edit, testFiles);
      if (run.kind !== 'ran') {
        left(run.why);
        continue;
      }
      if (run.reading.result === 'killed' && run.reading.killed === 'timed-out') {
        if (until >= lastEnd) left("the step's deadline came before its run ended");
        else if (added.length > 0) {
          for (const name of added) killing.add(name);
          killed.add(survivor);
        }
        continue;
      }
      // Such a run writes no report to judge by, so it is no verdict either way.
      if (run.reading.result !== 'exited') {
        const { reading } = run;
        left(
          `its test check ended ${reading.result === 'killed' ? reading.killed : reading.result}`,
        );
        continue;
      }
      const located = placedByClassname(
        withoutRoots(run.reports, roots),
        placedUnder(places, String(roots[0])),
      );
      for (const test of failuresOf(located)) {
        // A group fails with any of its tests, so it is no test that caught the mutant.
        if (!test.leaf || !counts(test, roots)) continue;
        killing.add(testPath(test));
        // The scratch tree is gone by the time the file is compared, so a path in it is kept as
        // one in the worktree. A relative one stays: it may start at a module's folder.
        const file = isAbsolutePath(test.location?.file ?? '')
          ? testFileOf(test, roots)
          : undefined;
        const kept =
          file === undefined
            ? test
            : { ...test, location: { ...test.location, file: `${worktree.path}/${file}` } };
        caught.set(JSON.stringify([testPath(test), kept.location]), kept);
        killed.add(survivor);
      }
    }
    return {
      killing: [...killing],
      unjudged,
      left: survivors.filter((survivor) => !killed.has(survivor)),
    };
  };

  /**
   * The paths of the failing tests of `failing` that are the round's own red tests: each fails by
   * its own assertion in a file the round changed, and the round added it or added a line to it.
   * A path a test that is none shares is left out.
   */
  const redTests = async (
    failing: readonly PlacedTest[],
    sentBack: StartedRound,
    added: readonly string[],
    worktree: WorktreeRef,
    modules: readonly EffectiveModule[],
    roots: readonly string[],
    signal: AbortSignal,
  ): Promise<string[] | { error: string }> => {
    const red = new Set<string>();
    const other = new Set<string>();
    for (const test of failing) {
      const path = testPath(test);
      const change =
        test.assertion === true || test.ownAssertion === true
          ? changeAt(test, sentBack.diff, modules, roots, foldCase)
          : undefined;
      let own = change !== undefined && added.includes(path);
      const line = test.location?.line;
      if (change !== undefined && !own && line !== undefined) {
        const read = await readFileAt(git, clone(worktree.repo), worktree.commit, change.path, {
          signal,
        });
        if ('error' in read) {
          return { error: `${change.path} at ${worktree.commit} cannot be read: ${read.error}` };
        }
        own = addsToTest(read.text, line, change.at);
      }
      (own ? red : other).add(path);
    }
    return [...red].filter((path) => !other.has(path));
  };

  /**
   * The text of each of `paths` at `commit` of `repo`, or why one cannot be read. A path of
   * `mayBeAbsent` reads as empty when the commit does not hold it.
   */
  const textsAt = async (
    repo: string,
    commit: string,
    paths: Iterable<string>,
    signal: AbortSignal,
    mayBeAbsent: ReadonlySet<string> = new Set(),
  ): Promise<{ texts: string[] } | { why: string }> => {
    const texts: string[] = [];
    for (const path of paths) {
      const read = mayBeAbsent.has(path)
        ? await readFileIfHeld(git, clone(repo), commit, path, signal)
        : await readFileAt(git, clone(repo), commit, path, { signal });
      if ('error' in read) return { why: `${path} at ${commit} cannot be read: ${read.error}` };
      texts.push(read.text);
    }
    return { texts };
  };

  /**
   * The first line the round removed of those the first round added that lies in none of `tests`, as
   * `path:line` in the file before the commits that removed it. Each file is asked only of the tests,
   * and the `reported` ones, that may stand in it. A diff names no rename, so a file keeps its path.
   */
  const removedOutside = async (
    { ranges, firstLines }: StartedRound,
    tests: readonly PlacedTest[],
    reported: readonly PlacedTest[],
    { repo, commit }: WorktreeRef,
    moduleOf: (path: string) => string | undefined,
    roots: readonly string[],
    signal: AbortSignal,
  ): Promise<{ at?: string } | { error: string }> => {
    const foldCase = foldsCase(platform);
    for (const range of ranges) {
      const read = await readDiff(git, clone(repo), range, { signal, removedAt: true });
      if ('error' in read) {
        return { error: `the change since ${range.from} cannot be read: ${read.error}` };
      }
      for (const file of read.files) {
        const { oldPath } = file;
        const lines = removedOf(file, firstLines).map((at) => Number(file.removedAt?.[at]));
        if (oldPath === undefined || lines.length === 0) continue;
        const before = await readFileAt(git, clone(repo), range.from, oldPath, { signal });
        if ('error' in before) {
          return { error: `${oldPath} at ${range.from} cannot be read: ${before.error}` };
        }
        const inFile = (test: PlacedTest): boolean =>
          mayStandIn(test, oldPath, roots, foldCase, moduleOf);
        // The run read the file as the round left it, so a report's lines are read there. This
        // range's end may still hold a file the round's tip does not.
        const after = await readFileIfHeld(git, clone(repo), commit, oldPath, signal);
        if ('error' in after) {
          return { error: `${oldPath} at ${commit} cannot be read: ${after.error}` };
        }
        const line = lineOutsideTests(
          before.text,
          lines,
          sightedIn(after.text, tests.filter(inFile)),
          reported.filter(inFile),
        );
        if (line !== undefined) return { at: `${oldPath}:${line}` };
      }
    }
    return {};
  };

  /** Clears the reports of the test map, or ends the step when one cannot be. */
  const clearReports = async ({
    modules,
    worktree,
    before,
  }: Proof): Promise<AttemptEnd | undefined> => {
    const patterns = modules.flatMap(({ module }) => [
      module.testReport.path,
      ...coveragePath(module),
      ...kindCoveragePath(module),
    ]);
    // A report an earlier run left must never stand for this run's, nor merge its hits into it.
    const unclear =
      patterns.map(unclearable).find((reason) => reason !== undefined) ??
      (await clearReportPaths(patterns, worktree.path, find, reports.clear));
    if (unclear === undefined) return undefined;
    // The setup ran: its reading, and its time on the receipt, stays.
    const end = blocked('environment', `the reports of the test map cannot be cleared: ${unclear}`);
    return before.length === 0 ? end : { ...end, readings: before };
  };

  /**
   * Runs the test line, when there is one: its reading, after the setup's, or how the step ends
   * when it did not exit.
   */
  const runTestCheck = async ({
    check,
    worktree,
    deadlineAt,
    signal,
    before,
  }: Proof): Promise<TestLineRun | AttemptEnd> => {
    const reading =
      check === undefined
        ? undefined
        : readingIn(check, await runCheck(check, worktree, deadlineAt, signal));
    const readings = reading === undefined ? [...before] : [...before, reading];
    // A check that did not exit read no report: it ends as any check does.
    if (reading !== undefined && reading.result !== 'exited') {
      return { ending: settleReadings(readings), readings };
    }
    return { reading, readings };
  };

  /** Runs each kind's line, adding its reading to `readings`. */
  const runKinds = async (
    { kinds, worktree, deadlineAt, signal }: Proof,
    readings: GravityReading[],
    { stuck }: Ends,
  ): Promise<KindReports | AttemptEnd> => {
    const unreported: string[] = [];
    // A kind's run that wrote no coverage report ran no test, as a module's.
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
    return { kindReports, unreported };
  };

  /** Reads each module's test report and looks for its coverage report. */
  const readModuleReports = (
    { modules, worktree, only, kinds, check }: Proof,
    { failed, stuck }: Ends,
  ): ModuleRead | AttemptEnd => {
    const read: MappedReport[] = [];
    const unreported: string[] = [];
    // Whether a module wrote nothing to read, or a kind ran whose tests no report names, so the
    // run says nothing of the tests named.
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
      // A module the batch added that wrote nothing may be one no confirmed line reaches.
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
    return { read, unreported, silent };
  };

  /** The reports as the proof judges them, and the file of each test a report names none for. */
  const placeReports = async (
    { modules, worktree, signal, sentBack }: Proof,
    reports: readonly MappedReport[],
    { stuck }: Ends,
  ): Promise<Placed | AttemptEnd> => {
    // The check's sandbox starts the run in the worktree's real path, where its runner writes
    // absolute paths when a link leads to the worktree (macOS's /tmp, a junction).
    const realRoot = realPathOf(worktree.path);
    const roots = [worktree.path, realRoot];
    const judged = withoutRoots(reports, roots);
    // A round that dismissed every survivor owes no kill.
    const owesKills = (sentBack?.survivors ?? []).length > 0 && sentBack?.dismissed !== true;
    // Such a round is judged test by test, so a test its report gives no file is looked for one.
    const placed = await classnameFiles(owesKills ? judged : [], {
      list: () => readFilesAt(git, clone(worktree.repo), worktree.commit, signal),
      read: (path) => readFileAt(git, clone(worktree.repo), worktree.commit, path, { signal }),
      modules,
      foldCase,
    });
    if ('error' in placed) {
      return stuck(
        `the tests the reports name no file for cannot be placed at ${worktree.commit}: ${placed.error}`,
      );
    }
    return { judged, places: placed.places, roots, realRoot, owesKills };
  };

  /**
   * A test the report places at no line is judged by the files as they were at the round's start:
   * those the round changed, and the test files the step changed that the round did not add. What a
   * merge of the base midway added is as old, though the start holds none of it: it counts in the
   * test files a `testFiles` run can load, so a namesake the run never executes hides no new test,
   * and in those the round changed, whose tests it may have moved into one of them. The texts at the
   * start are read only then, each once.
   */
  const readAtStart = async (
    { modules, worktree, signal, diff, sentBack, only, testFiles }: Proof,
    { judged }: Placed,
    { stuck }: Ends,
  ): Promise<StartTexts | AttemptEnd> => {
    let texts: string[] = [];
    let mergedAway: readonly string[] = [];
    const paths = new Set<string>();
    if (sentBack !== undefined && unplacedTests(judged).length > 0) {
      // A file the round made is not there as it starts, though a later part of its change, read
      // after a merge split the round, edits it.
      const made = new Set<string>();
      for (const { oldPath, newPath = '' } of sentBack.diff) {
        if (oldPath === undefined) made.add(newPath);
        else if (!made.has(oldPath)) paths.add(oldPath);
      }
      // A merge of the base midway may have brought in a file the round then changed.
      const changed = new Set(paths);
      for (const path of keptPaths(diff)) {
        if (!made.has(path) && isTestFile(modules, path)) paths.add(path);
      }
      const started = await textsAt(worktree.repo, sentBack.from, paths, signal, changed);
      const isTest = (path: string): boolean => isTestFile(modules, path);
      // With no merge there is nothing to count, so nothing is read for it.
      const run =
        only === undefined || sentBack.ranges.length < 2
          ? undefined
          : await readLoadable(
              git,
              clone(worktree.repo),
              worktree.commit,
              testFiles,
              isTest,
              signal,
            );
      if (run !== undefined && 'why' in run) return stuck(run.why);
      const read =
        'why' in started
          ? started
          : await withMergeAdditions(
              git,
              clone(worktree.repo),
              started.texts,
              sentBack.ranges,
              (path) => isTest(path) && (run === undefined || run.loads(path) || changed.has(path)),
              signal,
              paths,
            );
      if ('why' in read) return stuck(read.why);
      texts = read.texts;
      mergedAway = read.removed ?? [];
    }
    return { texts, paths, mergedAway };
  };

  /** What a sent-back round did to the tests: those it added, and whether it changed a kind's. */
  const roundTests = async (
    { modules, worktree, signal, diff, sentBack, only, testFiles }: Proof,
    { judged, places, realRoot }: Placed,
    atStart: StartTexts,
    { stuck }: Ends,
  ): Promise<RoundTests | AttemptEnd> => {
    // A kind's run names no test, so a file of a kind the round changed is proven by the kind failing,
    // unless the round may correct (`corrects`) and only edited a held file where it declares no
    // more tests than before.
    const kindPaths = new Set(
      sentBack === undefined
        ? []
        : kindFiles(modules, keptPaths(sentBack.diff), foldCase).flatMap(({ files }) => files),
    );
    const changesKind = (sentBack?.diff ?? []).some(
      (file) =>
        file.newPath !== undefined &&
        kindPaths.has(file.newPath) &&
        (sentBack?.corrects !== true ||
          !sentBack.held.includes(file.newPath) ||
          declaresMoreTests(file)),
    );
    const changed = new Set([
      ...keptPaths(diff),
      ...(sentBack?.diff ?? []).flatMap(({ oldPath, newPath }) => [oldPath, newPath]),
    ]);
    let added: string[] = [];
    if (sentBack !== undefined) {
      added = testsAddedBy(
        withoutOlder(judged, places, changed),
        sentBack.diff,
        worktree.path,
        foldCase,
        atStart.texts,
        realRoot,
        moduleIn(modules),
        atStart.mergedAway,
      );
      // A test no added line declares may be one of a test file nothing changed: they are read then.
      const unwritten = addedByNoLine(judged, sentBack.diff, added);
      if (unwritten.length > 0) {
        const isTest = (path: string): boolean => isTestFile(modules, path);
        // A namesake in a file a `testFiles` run never executes hides no new test.
        const run =
          only === undefined
            ? undefined
            : await readLoadable(
                git,
                clone(worktree.repo),
                worktree.commit,
                testFiles,
                isTest,
                signal,
              );
        if (run !== undefined && 'why' in run) return stuck(run.why);
        const others = sentBack.startFiles.filter(
          (path) => !atStart.paths.has(path) && isTest(path) && (run?.loads(path) ?? true),
        );
        const read = await textsAt(worktree.repo, sentBack.from, others, signal);
        if ('why' in read) return stuck(read.why);
        const older = declaredIn(unwritten, read.texts);
        added = added.filter((path) => !older.has(path));
      }
    }
    return { added, changesKind };
  };

  /**
   * The kills a round sent back for survivors is judged by, none for any other round; or how the
   * step ends.
   */
  const roundKills = async (
    { modules, worktree, deadlineAt, signal, sentBack, testFiles }: Proof,
    { judged, places, roots, owesKills }: Placed,
    added: readonly string[],
    { stuck, cancelled }: Ends,
  ): Promise<Killed | AttemptEnd> => {
    let kills: RoundKills | undefined;
    // The survivors a round proven by its own red test leaves, which the follow-up takes.
    let survivorsLeft: MutantRecord[] = [];
    if (sentBack === undefined || !owesKills) return { kills, survivorsLeft };
    const { survivors } = sentBack;
    const paths = sentBack.diff.map(({ oldPath, newPath }) => newPath ?? oldPath);
    const inTests = (path: string | undefined): boolean =>
      path !== undefined && inTestAreas(modules, path, foldCase);
    const testsOnly = paths.every(
      (path) => inTests(path) || (path !== undefined && isLooseHelper(modules, path, foldCase)),
    );
    // A round that added no test may have made one stronger, which only a kill shows.
    if (added.length > 0 || (testsOnly && paths.some(inTests))) {
      const located = placedByClassname(judged, placedUnder(places, worktree.path));
      const failing = failuresOf(located).filter(({ leaf }) => leaf);
      const reported = testsOf(located);
      const caught = new Map<string, ReportedTest>();
      const own = testsOnly
        ? await redTests(failing, sentBack, added, worktree, modules, roots, signal)
        : [];
      if ('error' in own) return stuck(own.error);
      // A test of the round must pass on its code and fail on a survivor to have killed it. An
      // added test alone proves a round by its kill; what a red round leaves alive is judged by
      // every test in a file it changed too.
      const failed = new Set(failing.map(testPath));
      const anyChanged = added.length === 0 || failing.length > 0;
      // A path an added test shares with a test of another file counts only where the round wrote.
      const shared = new Set(
        reported.map(testPath).filter((path, at, all) => all.indexOf(path) !== at),
      );
      const counts = (test: PlacedTest, treeRoots: readonly string[]): boolean => {
        const path = testPath(test);
        const wrote = (): boolean =>
          changeAt(test, sentBack.diff, modules, treeRoots, foldCase) !== undefined;
        if (failed.has(path)) return false;
        if (added.includes(path)) return !shared.has(path) || wrote();
        return anyChanged && wrote();
      };
      // Any other failing test refuses the round, so no survivor is run for it.
      const found = failing.every((test) => own.includes(testPath(test)))
        ? await killedSurvivors(survivors, added, counts, worktree, modules, {
            deadlineAt,
            testFiles,
            signal,
            places,
            caught,
          })
        : { killing: [], unjudged: [], left: [] };
      // A stop during the runs leaves them unjudged, which is no verdict of the tests.
      if (signal.aborted) return cancelled();
      // A survivor no run could judge may be the one a test kills, so the round is not refused.
      if (failing.length === 0 && found.killing.length === 0 && found.unjudged.length > 0) {
        const named = found.unjudged.slice(0, MOST_NAMED_SURVIVORS).join('; ');
        return stuck(
          `no new test fails on a surviving mutant, and some could not be judged: ${named}`,
        );
      }
      if (failing.length > 0) survivorsLeft = found.left;
      // A first round's line may go only from a test that shows what the round is for. A round
      // that added a test and is proven by its kill alone may tighten any line.
      const guarded = own.length > 0 || (added.length === 0 && found.killing.length > 0);
      // Each is a test seen to fail, in its own file: a passing namesake never stands in for it,
      // and a run its time limit ended names none.
      const tests = [...failing.filter((test) => own.includes(testPath(test))), ...caught.values()];
      const outside =
        guarded && sentBack.rewrites
          ? await removedOutside(
              sentBack,
              tests,
              reported.filter(({ leaf }) => leaf),
              worktree,
              moduleIn(modules),
              roots,
              signal,
            )
          : {};
      if ('error' in outside) return stuck(outside.error);
      kills = {
        added,
        killing: found.killing,
        names: new Map(
          [...reported, ...caught.values()].map((test) => [testPath(test), test.name]),
        ),
        red: own,
        ...(outside.at === undefined ? {} : { weakened: outside.at }),
        survivors: survivors.slice(0, MOST_NAMED_SURVIVORS).map((each) => survivorText(each)),
      };
    }
    return { kills, survivorsLeft };
  };

  /** The sent-back round `judgeMapped` is given, or none for one it judges as a first round. */
  const judgedRound = (
    sentBack: StartedRound | undefined,
    { added, changesKind }: RoundTests,
    kills: RoundKills | undefined,
  ): SentBackRound | undefined => {
    const started =
      sentBack === undefined
        ? undefined
        : {
            ...sentBack,
            // A kind's run names no test, so a round that added or changed one is proven by the kind
            // failing, never taken on trust; only an edit of a held file that `changesKind` lets
            // through is proven by passing.
            onCode: sentBack.onCode && !changesKind,
            addsTest: changesKind || added.length > 0,
            ...(kills === undefined ? {} : { kills }),
          };
    // A round that rewrote a first-round line may have weakened a red test. A round judged by its
    // kills is held to them, the Taster that reads it next sees it, and the Cellarman's correction
    // may while it adds no test.
    return sentBack?.rewrites === true &&
      kills === undefined &&
      !sentBack.tasted &&
      (started?.addsTest === true || !sentBack.corrects)
      ? undefined
      : started;
  };

  /** The step's end as `judgeMapped` rules on what was read, with the readings of the runs. */
  const verdictOf = (
    { modules, worktree, diff, of, check, named }: Proof,
    { run, read, silent, unreported, placed, round, survivorsLeft, ends }: Judged,
  ): AttemptEnd => {
    const { reading, readings } = run;
    const { judged, realRoot } = placed;
    // Only a count in the reason, which a route input and the status comment quote.
    const missing = named === undefined || silent ? undefined : unreportedNames(named, read);
    const total = named === undefined ? 0 : named.tests.length + named.regressionTests.length;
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
    // The reading names the failing tests the reports name: its tail may hold none.
    const readingsNamed = readings.map((each) =>
      each === reading ? withFailing(reading, read) : each,
    );
    if (!verdict.proven) return { ...ends.failed(verdict.why), readings: readingsNamed };
    // A round proven by passing or by killing names the tests that show the behaviour missing.
    const output =
      verdict.shownBy === undefined
        ? null
        : {
            shownBy: [...verdict.shownBy],
            ...(verdict.killsNoMutant === undefined
              ? {}
              : { killsNoMutant: [...verdict.killsNoMutant] }),
          };
    return {
      ending: { kind: 'succeeded', output },
      readings: readingsNamed,
      ...(missing === undefined ? {} : { unreported: unreportedRecord(missing) }),
      ...(survivorsLeft.length === 0 ? {} : { survivorsLeft }),
    };
  };

  /** The run of a red proof and its verdict: each step either reads on or ends the step. */
  const proveMapped = async (proof: Proof): Promise<AttemptEnd> => {
    const uncleared = await clearReports(proof);
    if (uncleared !== undefined) return uncleared;
    const run = await runTestCheck(proof);
    if ('ending' in run) return run;
    const ends = endsOf(proof.of, run.readings);
    const kinds = await runKinds(proof, run.readings, ends);
    if ('ending' in kinds) return kinds;
    const reports = readModuleReports(proof, ends);
    if ('ending' in reports) return reports;
    const placed = await placeReports(proof, [...reports.read, ...kinds.kindReports], ends);
    if ('ending' in placed) return placed;
    const atStart = await readAtStart(proof, placed, ends);
    if ('ending' in atStart) return atStart;
    const tests = await roundTests(proof, placed, atStart, ends);
    if ('ending' in tests) return tests;
    const killed = await roundKills(proof, placed, tests.added, ends);
    if ('ending' in killed) return killed;
    return verdictOf(proof, {
      run,
      read: reports.read,
      silent: reports.silent,
      unreported: [...kinds.unreported, ...reports.unreported],
      placed,
      round: judgedRound(proof.sentBack, tests, killed.kills),
      survivorsLeft: killed.survivorsLeft,
      ends,
    });
  };

  /** What step `of` itself changed in `ranges` (`readStepOwn`). */
  const readOwn = (
    batch: Batch,
    of: string,
    cwd: string,
    ranges: readonly CommitRange[],
    signal: AbortSignal,
  ) => readStepOwn(git, cwd, state?.(), { batchId: batch.id, of }, ranges, signal);

  /**
   * The round of step `of` its latest success ends, when a findings route, the Cellarman's
   * hand-over or the red step `red`'s own failure sent it back and it kept the first round's lines,
   * or a rewind scheduled it with a note, or with none when it starts on code; else undefined.
   */
  const sentBackOf = async (
    batch: Batch,
    of: string,
    to: string,
    rounds: Rounds,
    base: string | undefined,
    repo: string,
    red: string,
    signal: AbortSignal,
  ): Promise<StartedRound | AttemptEnd | undefined> => {
    const { cellarman, testsTaster } = options;
    if (base === undefined || cellarman === undefined) return undefined;
    const asked = askedOf(options.state?.(), batch.id, options.repositories);
    const round = sentBackRound(
      batch,
      of,
      (id, scheduledUnder) => cellarman(scheduledUnder, id, asked),
      true,
      red,
    );
    if (round === undefined) return undefined;
    // A rewind with no note asked for nothing, so only a round that starts on code is proven here.
    const onCode = startedOnCode(batch, of, rounds, round.from, red);
    if (round.noted === false && !onCode) return undefined;
    const changed = await readOwn(batch, of, clone(repo), [{ from: round.from, to }], signal);
    if ('error' in changed) {
      return blocked('environment', `the commits of step ${of} cannot be read: ${changed.error}`);
    }
    // A round a rewind with a note scheduled is asked to rewrite the batch's own tests. One with no
    // note asked for nothing, so it may not rewrite the first round's lines either.
    const [opening] = rounds;
    const firstRound =
      round.first ?? (round.noted === false && rounds.length > 1 ? opening : undefined);
    const survivors = survivorsSentBack(batch, of, red);
    let firstLines = new Map<string, Set<string>>();
    let rewrites = false;
    let corrects = false;
    let tasted = false;
    if (firstRound !== undefined) {
      const firstChange = await readOwn(batch, of, clone(repo), [firstRound], signal);
      if ('error' in firstChange) {
        return blocked(
          'environment',
          `the commits of step ${of} cannot be read: ${firstChange.error}`,
        );
      }
      firstLines = linesAddedBy(firstChange.files);
      rewrites = changed.files.some((file) => removedOf(file, firstLines).length > 0);
      // Only a round on code that the Cellarman, whose code ran it, or the Taster of the tests,
      // which reads it next, sent back may correct a line.
      const sentBy = (step: NonNullable<CheckRunnerOptions['testsTaster']>): boolean =>
        onCode &&
        round.first !== undefined &&
        sentFromCellarman(batch, of, (id, scheduledUnder) => step(scheduledUnder, id, asked), red);
      tasted = testsTaster !== undefined && sentBy(testsTaster);
      corrects = tasted || sentBy(cellarman);
      // A round sent for survivors is judged by its kills, which a rewrite does not waive.
      if (rewrites && !corrects && survivors.length === 0) return undefined;
    }
    const atBase = await readFilesAt(git, clone(repo), base, signal);
    if ('error' in atBase) {
      return blocked('environment', `the files at ${base} cannot be read: ${atBase.error}`);
    }
    // A file an earlier round added is as much the batch's own to update as one the base holds; an
    // edit names an old path, so it is not an addition, and the round's own additions are not earlier.
    const earlier = await readOwn(batch, of, clone(repo), rounds.slice(0, -1), signal);
    if ('error' in earlier) {
      return blocked('environment', `the commits of step ${of} cannot be read: ${earlier.error}`);
    }
    // The round's own change begins past a merge at its start.
    const [{ from } = round] = changed.ranges;
    // The rounds hold the Gauger's commits only: a file another step added is there as the round
    // starts.
    const atStart = await readFilesAt(git, clone(repo), from, signal);
    if ('error' in atStart) {
      return blocked('environment', `the files at ${from} cannot be read: ${atStart.error}`);
    }
    const files = new Set([...atBase.files, ...addedPaths(earlier.files), ...atStart.files]);
    const held = changed.files.flatMap(({ oldPath, newPath }) => {
      const path = newPath ?? oldPath;
      return path !== undefined && files.has(path) ? [path] : [];
    });
    return {
      from,
      startFiles: atStart.files,
      diff: changed.files,
      held,
      redTests: round.redTests,
      onCode,
      ranges: changed.ranges,
      firstLines,
      rewrites,
      corrects,
      tasted,
      survivors,
      dismissed: dismissedSurvivorsSentBack(batch, of, red),
    };
  };

  /** A red proof of what step `of` committed. */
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
    // A batch with no map was refused before its first step, so a red proof that finds none here
    // is Stuck.
    const maps = await mapsOf(worktree, signal, baseOnce);
    if ('ending' in maps) return maps;
    if (maps.kind === 'none') {
      const kept = options.testMap?.keptIn?.(worktree.repo) ?? 'repo';
      return blocked('environment', needsTestMap(recipe, worktree.repo, kept));
    }
    let rounds: Rounds | undefined;
    try {
      rounds = await stepCommits(batch, of, isAncestorIn(git, clone(worktree.repo), signal));
    } catch (error) {
      return blocked(
        'environment',
        `the commits of step ${of} cannot be read: ${messageOf(error)}`,
      );
    }
    if (rounds === undefined) {
      return blocked(
        'divergence',
        `step ${ref.stepId} proves the tests of step ${of}, which has no attempt that succeeded`,
      );
    }
    // In the clone, never by discovery in the worktree, which git would find by its `.git` file.
    const diff = await readOwn(batch, of, clone(worktree.repo), rounds, signal);
    if ('error' in diff) {
      return blocked('environment', `the commits of step ${of} cannot be read: ${diff.error}`);
    }
    const sentBack = await sentBackOf(
      batch,
      of,
      spanOf(rounds).to,
      rounds,
      maps.base?.commit,
      worktree.repo,
      ref.stepId,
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
    // A test of a kind the test check does not run is proven by the kind's own run.
    const kinds = planKinds(modules, checks.kinds, platform, keptPaths(diff.files), foldCase);
    if ('blocked' in kinds) return blocked('environment', kinds.blocked);
    if ('failed' in kinds) {
      const reason = `the red proof of step ${of} failed: ${kinds.failed}`;
      return { ending: { kind: 'failed', retryable: false, reason } };
    }
    // A repository with testFiles runs the test files the step changed, never the whole test check,
    // and no test line when it changed none but a kind's.
    const { testFiles } = checks;
    const byModule =
      testFiles === undefined
        ? undefined
        : namedTestFiles(
            modules,
            keptPaths(diff.files),
            foldCase,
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
    const preparing = prepare(worktree, deadlineAt, signal);
    const before = preparing === undefined ? [] : await preparing;
    if (!before.every(passed)) return { ending: settleReadings(before), readings: before };
    const named = stepTests(batch, of);
    return proveMapped({
      modules,
      worktree,
      deadlineAt,
      of,
      signal,
      check: testLine,
      only: byModule === undefined ? undefined : new Set(byModule.keys()),
      kinds: kinds.runs,
      before,
      diff: diff.files,
      named,
      sentBack,
      testFiles: files,
    });
  };

  return { proveRed };
}
