// `npm run check`: starts the typecheck, the linter, the tests and the six guards at once, since
// one after another they take about twice as long, mostly npm start-ups on Windows; prints each
// step's output in a fixed order with the failed steps last, and fails when any step fails. The
// npm scripts run through npm's own CLI (npm_execpath, set by `npm run check`), so package.json
// stays the one place for their commands and nothing starts a shell. Which tests it runs and
// when: .claude/rules/check-and-tests.md.

import { parseArgs } from 'node:util';
import { stopOnSignals, whyKilled } from '../src/platform/processes.ts';
import type { Affected } from './affected-tests/core.ts';
import type { ChangeOptions } from './affected-tests.ts';
import { outOfDate, type ReadText } from './deps-sync.ts';
import type { ProcessOutcome, RunProcess } from './process-runner.ts';
import { CI_STEP_DEADLINE_MS, runsInCi } from './test-budget-reporter.ts';

export interface CheckStep {
  // How the step is shown, as the command a contributor would type.
  label: string;
  // Arguments for this node.
  args: string[];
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

// node's coverage of the files run, as LCOV in lcov.info and without npm test's thresholds, which
// a part of the suite cannot meet: what a check step's uncovered-line check reads.
const LCOV = [
  '--experimental-test-coverage',
  '--test-reporter=lcov',
  '--test-reporter-destination=lcov.info',
];

const testCommand = (lcov: boolean): string[] => (lcov ? [...TEST_COMMAND, ...LCOV] : TEST_COMMAND);

/** `tests`, with the test files a change reaches made every test file when they would not fit. */
const fitTests = (tests: TestRun, lcov: boolean): TestRun =>
  tests.kind === 'some' ? withinCommandLine(tests, testCommand(lcov)) : tests;

// What a run of the tests does with coverage, in the step's label and the line before it.
const coverageOf = (lcov: boolean): string =>
  lcov ? 'with its coverage in lcov.info' : 'without coverage';

const testStep = (npmCli: string, given: TestRun, lcov: boolean): CheckStep[] => {
  const command = testCommand(lcov);
  const coverage = coverageOf(lcov);
  const tests = fitTests(given, lcov);
  switch (tests.kind) {
    case 'coverage':
      return [{ label: 'npm test', args: [npmCli, 'test'] }];
    case 'none':
      return [];
    case 'all':
      return [
        {
          label: `node --test (every test file, ${coverage})`,
          args: [...command, TEST_GLOB],
        },
      ];
    case 'some': {
      const { files } = tests;
      if (files.length === 0) return [];
      const count = files.length === 1 ? '1 test file' : `${files.length} test files`;
      const label = `node --test (${count} the change reaches${lcov ? `, ${coverage}` : ''})`;
      return [{ label, args: [...command, ...files] }];
    }
    default: {
      const never: never = tests;
      return never;
    }
  }
};

export const checkSteps = (
  npmCli: string,
  tests: TestRun = { kind: 'coverage' },
  lcov = false,
  // How many shards the unit tests run in; not read yet (#1715).
  _shards?: number,
): CheckStep[] => [
  { label: 'npm run typecheck', args: [npmCli, 'run', 'typecheck'] },
  { label: 'npm run lint', args: [npmCli, 'run', 'lint'] },
  ...testStep(npmCli, tests, lcov),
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
  /** How many shards the unit tests run in; 4 by default. Not read yet (#1715). */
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

/**
 * The check's options from its arguments: with --all, every test file with coverage, as CI runs
 * it; with --no-tests, no tests, as the push gate runs it; with neither, the test files the
 * change reaches, found by `affected`, the change since --base when given, a full commit id, as a
 * check step's testChanged runs it.
 */
export const checkMode = (
  argv: string[],
  affected: (base?: string) => Promise<Affected>,
): Pick<CheckOptions, 'affected' | 'noTests' | 'lcov'> => {
  const {
    all,
    'no-tests': noTests,
    base,
  } = parseArgs({
    args: argv,
    options: {
      all: { type: 'boolean', default: false },
      'no-tests': { type: 'boolean', default: false },
      base: { type: 'string' },
    },
  }).values;
  if (all && noTests) throw new Error('--all and --no-tests do not go together');
  if (base !== undefined) {
    if (all) throw new Error('--base and --all do not go together');
    if (noTests) throw new Error('--base and --no-tests do not go together');
    assertFullCommitId(base);
    return { affected: () => affected(base), lcov: true };
  }
  if (noTests) return { noTests: true };
  return all ? {} : { affected };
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
  const running = checkSteps(npmCli, tests, lcov).map(({ label, args }) => ({
    label,
    outcome: runProcess(execPath, args, cwd, { timeoutMs: stepTimeoutMs, signal }).catch(
      (error: unknown): ProcessOutcome => ({
        exitCode: null,
        output: error instanceof Error ? error.message : String(error),
      }),
    ),
  }));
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
