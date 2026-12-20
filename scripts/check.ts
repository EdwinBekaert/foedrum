// `npm run check`: starts the typecheck, the linter, the test runs and the guards at once, since
// one after another they take about twice as long, mostly npm start-ups on Windows; a step that
// merges the test runs' coverage starts when they have ended. It prints each step's output in a
// fixed order with the failed steps last, and fails when any step fails. The npm scripts run
// through npm's own CLI (npm_execpath, set by `npm run check`), so package.json stays the one
// place for their commands and nothing starts a shell. Which tests it runs and when:
// .claude/rules/check-and-tests.md.

import { parseArgs } from 'node:util';
import { stopOnSignals, whyKilled } from '../src/platform/processes.ts';
import type { Affected } from './affected-tests/core.ts';
import type { ChangeOptions } from './affected-tests.ts';
import { outOfDate, type ReadText } from './deps-sync.ts';
import type { ProcessOutcome, RunProcess } from './process-runner.ts';
import { SHARD_OPTION } from './refuse-process-starts.ts';
import { CI_STEP_DEADLINE_MS, MERGED_REPORTS, runsInCi } from './test-budget-reporter.ts';

export interface CheckStep {
  // How the step is shown, as the command a contributor would type.
  label: string;
  // Arguments for this node.
  args: string[];
  // Starts only once every test run has ended.
  afterTests?: true;
}

// Which tests the check runs: every test file with coverage, as npm test (--all), the test
// files a change reaches, or none, at the push gate (--no-tests).
export type TestRun = { kind: 'coverage' } | { kind: 'none' } | Affected;

// npm test's command without coverage and without its glob: the files go after it. A unit test
// holds package.json's test script to it.
export const TEST_COMMAND = [
  'scripts/with-checkout-tmp.ts',
  '--import',
  './scripts/test-cpu-time.ts',
  '--test',
  // A test that has not settled in five minutes fails by name, inside CI's job limit.
  '--test-timeout=300000',
  '--test-reporter=./scripts/spec-reporter.ts',
  '--test-reporter-destination=stdout',
  '--test-reporter=./scripts/test-budget-reporter.ts',
  '--test-reporter-destination=stdout',
];

// Every test file; node --test expands the glob itself.
export const TEST_GLOB = 'test/{unit,property,chaos}/**/*.test.ts';

// The unit files run in shards, each one process for its share of them. The property and chaos
// files are few and costly, so each keeps a process of its own and the ceiling on its CPU time.
const UNIT_DIR = 'test/unit/';
const UNIT_GLOB = `${UNIT_DIR}**/*.test.ts`;
const HEAVY_GLOB = 'test/{property,chaos}/**/*.test.ts';
const SHARDS = 4;

// The coverage thresholds of npm test, held on the merged report; a unit test holds these to
// package.json's test script.
const THRESHOLDS = ['--lines=90', '--branches=85', '--functions=90'];

// A test run's coverage in a report of its own and under no threshold, which the part of the
// suite one run reaches cannot meet.
const reportOf = (run: string): string => `${MERGED_REPORTS}${run}.lcov`;
const coverageTo = (run: string): string[] => [
  '--experimental-test-coverage',
  '--test-reporter=lcov',
  `--test-reporter-destination=${reportOf(run)}`,
];

// The name of a shard's coverage report, and the command of its run, its files left to add.
const shardName = (shard: number): string => `shard-${shard}`;
const shardCommand = (shard: number, covered: boolean): string[] => [
  ...TEST_COMMAND,
  SHARD_OPTION,
  ...(covered ? coverageTo(shardName(shard)) : []),
];

// Windows refuses a command line past 32,767 characters before node starts (spawn ENAMETOOLONG);
// the limit leaves room for node's own path and quotes, and holds on every platform, so a run
// behaves the same everywhere.
const COMMAND_LINE_LIMIT = 30_000;

/** Whether node's arguments, joined by spaces, fit a command line on every platform. */
export const fitsCommandLine = (args: readonly string[]): boolean =>
  args.join(' ').length <= COMMAND_LINE_LIMIT;

/**
 * The test files a change reaches, or every test file, saying why, when those files after
 * `command` would not fit a command line: past about 900 files the whole suite costs little more.
 */
export const withinCommandLine = (reached: Affected, command: readonly string[]): Affected =>
  reached.kind === 'some' && !fitsCommandLine([...command, ...reached.files])
    ? {
        kind: 'all',
        why: `the ${reached.files.length} test files the change reaches make a command line longer than ${COMMAND_LINE_LIMIT} characters`,
      }
    : reached;

/** `tests`, with the test files a change reaches made every test file when they would not fit. */
const fitTests = (tests: TestRun, lcov: boolean): TestRun =>
  // A shard's command is the longest one, and the files are counted as if one run got them all.
  tests.kind === 'some' ? withinCommandLine(tests, shardCommand(1, lcov)) : tests;

// What a run of the tests does with coverage, in the line before the steps' output.
const coverageOf = (lcov: boolean): string =>
  lcov ? 'with its coverage in lcov.info' : 'without coverage';

// One test run: which files it says it runs, the name of its coverage report, and node's
// arguments.
interface SuiteRun {
  which: string;
  name: string;
  args: string[];
}

// A shard's run; `rest` says which files it runs.
const shardRun = (
  which: string,
  shard: number,
  covered: boolean,
  rest: readonly string[],
): SuiteRun => ({
  which,
  name: shardName(shard),
  args: [...shardCommand(shard, covered), ...rest],
});

// The run of property and chaos files, one process per file.
const heavyRun = (which: string, covered: boolean, files: readonly string[]): SuiteRun => {
  const name = 'heavy';
  return { which, name, args: [...TEST_COMMAND, ...(covered ? coverageTo(name) : []), ...files] };
};

const everyFileRuns = (covered: boolean, shards: number): SuiteRun[] => [
  ...Array.from({ length: shards }, (_, at) =>
    shardRun(`every test file in ${UNIT_DIR}, shard ${at + 1}/${shards}`, at + 1, covered, [
      `--test-shard=${at + 1}/${shards}`,
      UNIT_GLOB,
    ]),
  ),
  heavyRun('every test file in test/property/ and test/chaos/', covered, [HEAVY_GLOB]),
];

const countOf = (files: readonly string[]): string =>
  files.length === 1 ? '1 test file' : `${files.length} test files`;

// The unit files are dealt over the shards in their sorted order, so a run splits them the same
// way every time. No run gets no file: node would then run every test file it finds.
const reachedRuns = (files: readonly string[], covered: boolean, shards: number): SuiteRun[] => {
  const unit = files.filter((file) => file.startsWith(UNIT_DIR)).sort();
  const heavy = files.filter((file) => !file.startsWith(UNIT_DIR));
  const count = Math.min(shards, unit.length);
  const runs = Array.from({ length: count }, (_, at) => {
    const own = unit.filter((_, index) => index % count === at);
    const which = `${countOf(own)} the change reaches, shard ${at + 1}/${count}`;
    return shardRun(which, at + 1, covered, own);
  });
  if (heavy.length === 0) return runs;
  const which = `${countOf(heavy)} the change reaches, one process per file`;
  return [...runs, heavyRun(which, covered, heavy)];
};

const suiteRuns = (tests: TestRun, covered: boolean, shards: number): SuiteRun[] => {
  switch (tests.kind) {
    case 'coverage':
    case 'all':
      return everyFileRuns(covered, shards);
    case 'some':
      return reachedRuns(tests.files, covered, shards);
    case 'none':
      return [];
    default: {
      const never: never = tests;
      return never;
    }
  }
};

// The test runs and, when they collect coverage, the step that merges it.
const testSteps = (given: TestRun, lcov: boolean, shards: number): CheckStep[] => {
  const tests = fitTests(given, lcov);
  const full = tests.kind === 'coverage';
  const covered = full || lcov;
  const runs = suiteRuns(tests, covered, shards);
  const steps: CheckStep[] = runs.map(({ which, args }) => ({
    label: `node --test (${which}${covered ? ', with coverage' : ''})`,
    args,
  }));
  if (!covered || runs.length === 0) return steps;
  return [
    ...steps,
    {
      label: 'node scripts/merge-coverage.ts',
      args: [
        'scripts/merge-coverage.ts',
        ...(full ? THRESHOLDS : []),
        ...(lcov ? ['--out=lcov.info'] : []),
        ...runs.map(({ name }) => reportOf(name)),
      ],
      afterTests: true,
    },
  ];
};

export const checkSteps = (
  npmCli: string,
  tests: TestRun = { kind: 'coverage' },
  lcov = false,
  // How many shards the unit tests run in.
  shards = SHARDS,
): CheckStep[] => [
  { label: 'npm run typecheck', args: [npmCli, 'run', 'typecheck'] },
  { label: 'npm run lint', args: [npmCli, 'run', 'lint'] },
  ...testSteps(tests, lcov, shards),
  { label: 'node scripts/check-test-layers.ts', args: ['scripts/check-test-layers.ts'] },
  { label: 'node scripts/check-import-cycles.ts', args: ['scripts/check-import-cycles.ts'] },
  { label: 'node scripts/check-deps.ts --offline', args: ['scripts/check-deps.ts', '--offline'] },
  { label: 'node scripts/check-adr-numbers.ts', args: ['scripts/check-adr-numbers.ts'] },
  {
    label: 'node scripts/check-house-yeast-rules.ts',
    args: ['scripts/check-house-yeast-rules.ts'],
  },
  { label: 'node scripts/check-sentence-lines.ts', args: ['scripts/check-sentence-lines.ts'] },
  { label: 'node scripts/check-adr-comments.ts', args: ['scripts/check-adr-comments.ts'] },
];

// The line that says which tests run, before the steps' output.
const testsLine = (tests: TestRun, lcov: boolean): string => {
  switch (tests.kind) {
    case 'coverage':
      return '';
    case 'none':
      return 'No tests run here: CI runs them (npm run check -- --all).\n';
    case 'all':
      return `Every test file runs, ${coverageOf(lcov)}: ${tests.why}\n`;
    case 'some':
      return tests.files.length === 0
        ? 'No test file reached by the change.\n'
        : `Test files the change reaches (${tests.files.length}):\n${tests.files.map((file) => `  ${file}\n`).join('')}`;
    default: {
      const never: never = tests;
      return never;
    }
  }
};

// The test files the change reaches, or every test file when the change cannot be read.
export const affectedOrAll = async (affected: () => Promise<Affected>): Promise<Affected> => {
  try {
    return await affected();
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { kind: 'all', why: `the change could not be read: ${why}` };
  }
};

const findTests = async (affected: (() => Promise<Affected>) | undefined): Promise<TestRun> =>
  affected === undefined ? { kind: 'coverage' } : affectedOrAll(affected);

export interface CheckOptions {
  env: NodeJS.ProcessEnv;
  execPath: string;
  runProcess: RunProcess;
  cwd: string;
  // Reads the checkout's lock files, to tell whether node_modules is up to date; the real file
  // system by default.
  read?: ReadText;
  write: (text: string) => void;
  /** Each step's deadline; stepDeadlineMs by default. */
  stepTimeoutMs?: number;
  /** Stops the check: every step still running is killed with the processes it started. */
  signal?: AbortSignal;
  /**
   * Finds the test files the change reaches, which the check runs without coverage; without it
   * and without `noTests`, every test file runs with coverage, as npm test (`npm run check --
   * --all`).
   */
  affected?: () => Promise<Affected>;
  /** Runs no tests, finding no change: the push gate's check (`npm run check -- --no-tests`). */
  noTests?: boolean;
  /** Writes the coverage of the test files run to lcov.info, without thresholds. */
  lcov?: boolean;
  /** How many shards the unit tests run in; 4 by default (`--shards`). */
  shards?: number;
}

// Each step's deadline: well under the local gate's 600 s, so a step that hangs fails here, named
// and with its output so far, instead of the gate giving up on the whole check.
const STEP_TIMEOUT_MS = 300_000;

/**
 * The deadline of each step for a run in `env` of the given tests: longer for CI's full run (`npm
 * run check -- --all`), which the whole suite needs; STEP_TIMEOUT_MS otherwise.
 */
export const stepDeadlineMs = (env: NodeJS.ProcessEnv, tests: TestRun): number =>
  runsInCi(env) && tests.kind === 'coverage' ? CI_STEP_DEADLINE_MS : STEP_TIMEOUT_MS;

/**
 * Throws unless `base` is a full SHA-1 or SHA-256 commit id: git would read anything else as a
 * revision or an option.
 */
export const assertFullCommitId = (base: string, option = '--base'): void => {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base)) {
    throw new Error(`${option} must be a full commit id, not ${JSON.stringify(base)}`);
  }
};

const shardsFrom = (text: string): number => {
  if (!/^[1-9]\d*$/.test(text)) {
    throw new Error(`--shards must be a whole number of 1 or more, not ${JSON.stringify(text)}`);
  }
  return Number(text);
};

/**
 * The check's options from its arguments: with --all, every test file with coverage, as CI runs
 * it; with --no-tests, no tests, as the push gate runs it; with neither, the test files the
 * change reaches, found by `affected`, the change since --base when given, a full commit id, as a
 * check step's testChanged runs it. --shards says how many shards the unit tests run in.
 */
export const checkMode = (
  argv: string[],
  affected: (base?: string) => Promise<Affected>,
): Pick<CheckOptions, 'affected' | 'noTests' | 'lcov' | 'shards'> => {
  const {
    all,
    'no-tests': noTests,
    base,
    shards: given,
  } = parseArgs({
    args: argv,
    options: {
      all: { type: 'boolean', default: false },
      'no-tests': { type: 'boolean', default: false },
      base: { type: 'string' },
      shards: { type: 'string' },
    },
  }).values;
  const shards = given === undefined ? {} : { shards: shardsFrom(given) };
  if (all && noTests) throw new Error('--all and --no-tests do not go together');
  if (base !== undefined) {
    if (all) throw new Error('--base and --all do not go together');
    if (noTests) throw new Error('--base and --no-tests do not go together');
    assertFullCommitId(base);
    return { affected: () => affected(base), lcov: true, ...shards };
  }
  if (noTests) return { noTests: true, ...shards };
  return all ? shards : { affected, ...shards };
};

const withNewline = (text: string): string =>
  text === '' || text.endsWith('\n') ? text : `${text}\n`;

// Resolves to the exit code.
export const runCheck = async ({
  env,
  execPath,
  runProcess,
  cwd,
  read,
  write,
  stepTimeoutMs: givenTimeoutMs,
  signal,
  affected,
  noTests = false,
  lcov = false,
  shards,
}: CheckOptions): Promise<number> => {
  // A worktree without node_modules of its own would run every step against the packages of the
  // checkout above it: say so in the gate's line before starting anything.
  const stale = await outOfDate(cwd, read);
  if (stale !== undefined) {
    write(`node_modules is out of date with package-lock.json (${stale.reason}); run npm ci\n`);
    return 1;
  }
  const npmCli = env.npm_execpath;
  if (npmCli === undefined || npmCli === '') {
    write('npm_execpath is not set: run this as `npm run check`.\n');
    return 1;
  }
  const tests: TestRun = noTests ? { kind: 'none' } : fitTests(await findTests(affected), lcov);
  write(testsLine(tests, lcov));
  const stepTimeoutMs = givenTimeoutMs ?? stepDeadlineMs(env, tests);
  // The runner kills a step's whole tree at the deadline or when the check is stopped. A runner
  // that rejects counts as a failed step, so the other steps are still waited for.
  const testRuns: Promise<ProcessOutcome>[] = [];
  const running = checkSteps(npmCli, tests, lcov, shards).map(({ label, args, afterTests }) => {
    const start = () =>
      runProcess(execPath, args, cwd, { timeoutMs: stepTimeoutMs, signal }).catch(
        (error: unknown): ProcessOutcome => ({
          exitCode: null,
          output: error instanceof Error ? error.message : String(error),
        }),
      );
    // The merge reads the reports the test runs write. It also runs after a failed one, so the
    // coverage of the tests that did run is still shown.
    const outcome = afterTests ? Promise.all(testRuns).then(start) : start();
    if (args.includes('--test')) testRuns.push(outcome);
    return { label, outcome };
  });
  // Passing steps in step order, each as soon as it and the steps before it are done. Failed
  // steps come last, just before the summary: the local gate shows only the end of the output.
  const failed: { label: string; output: string }[] = [];
  for (const { label, outcome } of running) {
    const { exitCode, output, killed } = await outcome;
    const why = whyKilled(killed, stepTimeoutMs);
    const text = `> ${label}\n${withNewline(output)}${why === undefined ? '' : `${why}\n`}`;
    if (exitCode === 0) write(text);
    else failed.push({ label: why === undefined ? label : `${label} (${why})`, output: text });
  }
  if (failed.length === 0) return 0;
  for (const { output } of failed) write(output);
  write(`✖ npm run check failed: ${failed.map(({ label }) => label).join(', ')}\n`);
  return 1;
};

/**
 * The test files the change in the checkout at `cwd` reaches through the whole chain of imports,
 * since `base` or the merge base with origin/main: npm run check's reach. `checkout` gives the
 * git and file reads, so a test can answer them.
 */
export const checkTestsFrom = async (
  checkout: (cwd: string) => Promise<ChangeOptions>,
  cwd: string,
  base?: string,
): Promise<Affected> => {
  const { affectedByChange } = await import('./affected-tests.ts');
  return affectedByChange(
    { ...(await checkout(cwd)), ...(base === undefined ? {} : { base }) },
    'chain',
  );
};

/** The real git and file reads of the checkout at `cwd`, loaded when they are first asked for. */
export const realCheckout = async (cwd: string): Promise<ChangeOptions> =>
  (await import('./affected-tests.ts')).inCheckout(cwd);

/** `checkTestsFrom` for the checkout at `cwd`, in the shape npm run check's mode takes. */
export const checkTestsIn =
  (cwd: string, checkout = realCheckout) =>
  (base?: string): Promise<Affected> =>
    checkTestsFrom(checkout, cwd, base);

if (import.meta.main) {
  const { spawnProcess } = await import('./process-runner.ts');
  const cwd = process.cwd();
  // Outside Windows the steps lead process groups of their own, which a Ctrl+C in the terminal
  // does not reach, and on Windows npm's children would outlive it: kill their trees instead.
  // The gate stops the check with SIGTERM before SIGKILL (killProcessTree), so this process
  // kills the steps' trees. Only a SIGKILL without that warning leaves them running.
  process.exitCode = await runCheck({
    env: process.env,
    execPath: process.execPath,
    runProcess: spawnProcess,
    cwd,
    write: (text) => process.stdout.write(text),
    signal: stopOnSignals(),
    ...checkMode(process.argv.slice(2), checkTestsIn(cwd)),
  });
}
