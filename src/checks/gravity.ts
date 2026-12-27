// Gravity readings, the core: which command line each check of a check step runs on this platform,
// what one run read, and the step's outcome from its readings. Pure; check-runner.ts runs the
// commands. The rules are docs/design/checks/check-steps.md's.

import type { AttemptEnd } from '../engine/brewer-runner.ts';
import type { Ending } from '../engine/decide.ts';
import { fileName } from '../formats/manifest-reader.ts';
import { findSecrets } from '../formats/secrets.ts';
import type { TestReport } from '../formats/test-report.ts';
import { lastLine } from '../platform/errors.ts';
import {
  type GravityReading,
  MAX_TAIL_LENGTH,
  MAX_TEST_NAME_LENGTH,
  MOST_FAILING_TESTS,
} from '../schemas/events.ts';
import type { CheckName, Command } from '../schemas/primitives.ts';
import type { CheckRef } from '../schemas/recipe.ts';
import { quoted } from './quoted.ts';

/**
 * The command behind each check of a repository, or null where it has none, and the test of the
 * changed code a check step runs in place of `test`.
 */
export type RepositoryChecks = Readonly<Record<CheckName, Command | null>> & {
  readonly testChanged?: Command | undefined;
  /** The command that runs the test files `{files}` names: a mutant's run and the red proof use it. */
  readonly testFiles?: Command | undefined;
  /** The test line the checks of an open pull request's merged tree run in place of `test`. */
  readonly testMerged?: Command | undefined;
  /**
   * The command per test kind the test map names, which runs the test files of that kind `{files}`
   * names and writes the kind's coverage report; a check step runs it right after `test`.
   */
  readonly kinds?: Readonly<Record<string, Command>> | undefined;
};

// None of a repository's checks: what a step of literal commands plans against.
export const NO_CHECKS: RepositoryChecks = {
  build: null,
  typecheck: null,
  lint: null,
  format: null,
  test: null,
};

/** A check step's attempt ended Stuck, on its environment or on a divergence, saying why. */
export const blocked = (
  blockerKind: 'environment' | 'divergence',
  summary: string,
): AttemptEnd => ({
  ending: { kind: 'blocked', blockerKind, summary },
});

/** What `testChanged` holds for the commit a batch's change starts from. */
const BASE = '{base}';

/**
 * What `testChanged` holds for the base the checked tip holds: the latest one the batch merged on
 * its line, else its start.
 */
const MERGED = '{merged}';

/** A check ready to run: its command line on this platform, or a skip. */
export type PlannedCheck =
  | { kind: 'skip'; check: CheckName }
  /** `check` is absent for a Brewery's literal command and a repository's setup. */
  /** `changed`: the repository's testChanged in place of its test. */
  /** `settleMs`: a started app, which the start rule reads. */
  | {
      kind: 'run';
      check?: CheckName;
      setup?: true;
      changed?: true;
      settleMs?: number;
      command: string;
    };

/** What the process runner answered for one command. */
export interface CheckRun {
  exitCode: number | null;
  output: string;
  killed?: 'timed-out' | 'stopped' | 'too-much-output';
  /** The signal that ended it when the runner did not send it. */
  signal?: string;
  /** How long it ran: the engine's own work in the step. */
  durationMs: number;
}

/** The line `command` runs on `platform`: its override there, else `run`. */
export function commandLine(command: Command, platform: NodeJS.Platform): string {
  if (typeof command === 'string') return command;
  switch (platform) {
    case 'win32':
      return command.windows ?? command.run;
    case 'darwin':
      return command.macos ?? command.run;
    case 'linux':
      return command.linux ?? command.run;
    default:
      return command.run;
  }
}

/**
 * The line `testChanged` runs on `platform` from the commit `base`, `{base}` replaced, and
 * `{merged}` by the base the tip holds, `base` itself when it is not given.
 */
export const testChangedLine = (
  testChanged: Command,
  platform: NodeJS.Platform,
  base: string,
  merged = base,
): string => commandLine(testChanged, platform).replaceAll(BASE, base).replaceAll(MERGED, merged);

/** What `testFiles` holds for the test files a run names. */
const FILES = '{files}';

const LISTABLE = /^(?!-)[\w./@+-]+$/;

/**
 * Whether a path goes on a command line as one word, which a space or a shell character would
 * split, and as a file, which a leading dash would make an option of the test runner.
 */
export const listable = (path: string): boolean => LISTABLE.test(path);

/**
 * A name that marks a test: `test(s)` or `spec(s)` between separators, or a `Test(s)` or
 * `Spec(s)` suffix right before the extension (`add.test.mjs`, `tests.py`, `CalculatorTests.cs`).
 */
const TEST_NAME = /(?:^|[._-])(?:tests?|specs?)(?:[._-]|$)|(?:Tests?|Specs?)\.[^.]+$/;

/** A data file's extension: a fixture whose name holds `.test.` is no test, and a runner cannot load it. */
const DATA_NAME = /\.(?:jsonc?|ya?ml|toml|xml|csv|txt|md|snap|snapshot)$/i;

/**
 * Whether the file name of `path` marks a test, as a runner given a fixture or a helper would report
 * it as a failing test: the files-only red proof names such a file in a helper folder too.
 */
export const namesTestFile = (path: string): boolean => {
  const name = fileName(path);
  return TEST_NAME.test(name) && !DATA_NAME.test(name);
};

/**
 * A helper's file name, or one a runner or an engine takes for the setup of a folder (`conftest.py`,
 * `__init__.py`, `Application.cfc`).
 */
const SUPPORT_NAME = /^(?:(?:helpers?|conftest|__init__)(?:\.[^.]+)?|application\.cfc)$/i;

/** A folder of helpers, fixtures or mocks, which holds no test. */
const SUPPORT_FOLDER = /(?:^|\/)(?:helpers|fixtures|__fixtures__|__mocks__)\//i;

/** Whether `path` lies in a folder of helpers, fixtures or mocks. */
export const inSupportFolder = (path: string): boolean => SUPPORT_FOLDER.test(path);

/** The extension of a file of code a test runner loads: any other file of a test area is data. */
const CODE_NAME =
  /\.(?:[cm]?[jt]sx?|py|rb|go|java|kt|kts|scala|groovy|cs|fs|vb|php|rs|swift|c|cc|cpp|h|hpp|ex|exs|clj|dart|lua|pl|r|sh|ps1|cfc)$/i;

/** Whether the file name of `path` is one of code a test runner loads. */
export const isCodeFile = (path: string): boolean => CODE_NAME.test(fileName(path));

/**
 * Whether `path`, a file of a test area, is a helper, a fixture, a mock or a data file, or of a
 * language not among `own`: told by its name, folder or extension, as the engine reads no content.
 */
export const isTestSupportFile = (path: string, own?: readonly string[]): boolean => {
  const name = fileName(path);
  const lower = name.toLowerCase();
  return (
    !isCodeFile(path) ||
    (own !== undefined && !own.some((extension) => lower.endsWith(`.${extension}`))) ||
    SUPPORT_NAME.test(name) ||
    inSupportFolder(path)
  );
};

/** Why a test file's path cannot be listed. */
export const unlistable = (path: string): string =>
  `the test file name ${quoted(path)} cannot be listed on one line`;

/**
 * The line `testFiles` runs on `platform` for `files`, `{files}` replaced by their paths with a
 * space between them; a path a line cannot carry as one word is refused.
 */
export const testFilesLine = (
  testFiles: Command,
  platform: NodeJS.Platform,
  files: readonly string[],
): string => {
  const odd = files.find((file) => !listable(file));
  if (odd !== undefined) throw new Error(unlistable(odd));
  return commandLine(testFiles, platform).replaceAll(FILES, files.join(' '));
};

/**
 * The checks of a step, in order, as `repository` maps the named ones: with the change's `base`,
 * its `testChanged` in place of `test`, `{base}` replaced, and `{merged}` by the base the tip
 * holds (`merged`).
 */
export function planChecks(
  checks: readonly CheckRef[],
  repository: RepositoryChecks,
  platform: NodeJS.Platform,
  base?: string,
  merged?: string,
): PlannedCheck[] {
  return checks.map((check): PlannedCheck => {
    if (typeof check !== 'string') return { kind: 'run', command: commandLine(check, platform) };
    const command = repository[check];
    if (command === null) return { kind: 'skip', check };
    const { testChanged } = repository;
    if (check === 'test' && testChanged !== undefined && base !== undefined) {
      const line = testChangedLine(testChanged, platform, base, merged);
      return { kind: 'run', check, changed: true, command: line };
    }
    return { kind: 'run', check, command: commandLine(command, platform) };
  });
}

/** Which test a check step in `repo` runs and what the full gate is, for doctor. */
export function testGateOf(
  repo: string,
  repository: RepositoryChecks,
  platform: NodeJS.Platform,
): string {
  const { test, testChanged } = repository;
  if (test === null) return `${repo}: no test check`;
  const full = commandLine(test, platform);
  return testChanged === undefined
    ? `${repo}: the check step runs the full test (${full})`
    : `${repo}: the check step runs only testChanged (${commandLine(testChanged, platform)}); your pull request's CI must run the full test (${full})`;
}

/** The end of `output` that a reading keeps (`MAX_TAIL_LENGTH`), never half a character. */
export function tailOf(output: string): string {
  if (output.length <= MAX_TAIL_LENGTH) return output;
  const tail = output.slice(-MAX_TAIL_LENGTH);
  // The second half of a surrogate pair whose first half was cut off.
  const first = tail.charCodeAt(0);
  return first >= 0xdc00 && first <= 0xdfff ? tail.slice(1) : tail;
}

/**
 * `output` with each line that can reach the tail left out when it looks like a secret, saying
 * what it looked like. A check runs code a brewer may have written, so what it prints is
 * untrusted. A commit hash counts too: the engine cannot tell one from a 40-character key. Only
 * the lines the tail can keep are read, from the end, and of a long line only its end, so output
 * written to stall the patterns costs no more than a tail's worth.
 */
export function withoutSecrets(output: string): string {
  const lines = output.split('\n');
  // Counted as kept once left out, so the tail never reaches a line that was not read.
  let kept = 0;
  for (let index = lines.length - 1; index >= 0 && kept < MAX_TAIL_LENGTH; index--) {
    const line = lines[index] ?? '';
    const read = line.length > 2 * MAX_TAIL_LENGTH ? line.slice(-2 * MAX_TAIL_LENGTH) : line;
    const [secret] = findSecrets(read, () => false);
    const left =
      secret === undefined ? line : `[left out: a line that looks like a secret (${secret.kind})]`;
    lines[index] = left;
    kept += left.length + 1;
  }
  return lines.join('\n');
}

/** Whether `end`'s test check ran the repository's testChanged, which may leave tests unrun. */
export const ranChanged = (end: AttemptEnd): boolean =>
  end.readings?.some((reading) => 'changed' in reading) === true;

/** What one run of `check` read. */
export function readingOf(
  check: Extract<PlannedCheck, { kind: 'run' }>,
  run: CheckRun,
): GravityReading {
  const ran = {
    ...(check.check === undefined ? {} : { check: check.check }),
    ...(check.setup === undefined ? {} : { setup: check.setup }),
    ...(check.changed === undefined ? {} : { changed: check.changed }),
    command: check.command,
    durationMs: run.durationMs,
  };
  // Secrets out first, so the bound never keeps half of one.
  const tail = tailOf(withoutSecrets(run.output));
  if (run.killed !== undefined) return { result: 'killed', ...ran, killed: run.killed, tail };
  if (run.signal !== undefined) return { result: 'signaled', ...ran, signal: run.signal, tail };
  if (run.exitCode === null) return { result: 'unstarted', ...ran, tail };
  return { result: 'exited', ...ran, exitCode: run.exitCode, tail };
}

type Exited = Extract<GravityReading, { result: 'exited' }>;
type Failing = NonNullable<Exited['failing']>;

/**
 * A failing test's name as a reading keeps it: on one line, left out when it looks like a secret,
 * since a brewer may have written it, and cut to `max`, never half a character. A mutant's texts
 * are kept the same way.
 */
export const keptName = (name: string, max = MAX_TEST_NAME_LENGTH): string => {
  const line = name.replace(/\s+/g, ' ').trim();
  if (findSecrets(line, () => false).length > 0)
    return '[left out: a name that looks like a secret]';
  if (line.length <= max) return line;
  const kept = line.slice(0, max - 1);
  // The first half of a surrogate pair whose second half was cut off.
  const last = kept.charCodeAt(kept.length - 1);
  return `${last >= 0xd800 && last <= 0xdbff ? kept.slice(0, -1) : kept}…`;
};

/**
 * `reading` with the failing tests `reports` name, since a command that writes its reports to files
 * may print nothing; only the leaves, as a suite's result follows its tests'.
 */
export function withFailing(
  reading: GravityReading,
  reports: readonly TestReport[],
): GravityReading {
  if (reading.result !== 'exited' || reading.exitCode === 0) return reading;
  const names = reports
    .flatMap(({ tests }) => tests)
    .filter(({ result, leaf }) => leaf && result === 'failed')
    .map(({ name }) => keptName(name))
    .filter((name) => name !== '');
  const tests = names.slice(0, MOST_FAILING_TESTS);
  if (tests.length === 0) return reading;
  return { ...reading, failing: { tests, more: names.length - tests.length } };
}

/** The most of a command a line or a reason naming failing tests shows, so the count fits after it. */
const MOST_COMMAND = 80;

/** `command` cut to `MOST_COMMAND` characters, never half of one, with `…` when it was. */
export const shortCommand = (command: string): string => {
  const chars = [...command];
  return chars.length <= MOST_COMMAND ? command : `${chars.slice(0, MOST_COMMAND - 1).join('')}…`;
};

/** The most failing tests a reason names, and the most characters their names take. */
const MOST_REASON_TESTS = 3;
const MOST_REASON_NAMES = 300;

/** How many tests failed, as a reason and a comment say it: `5 tests failing`. */
export const testsFailing = ({ tests, more }: Failing): string => {
  const count = tests.length + more;
  return `${count} ${count === 1 ? 'test' : 'tests'} failing`;
};

/**
 * The failing tests as a reason says them, the count first: `5 tests failing: a, b, …`. The names
 * stop at `MOST_REASON_TESTS` or `MOST_REASON_NAMES` characters, the first always kept, so ten long
 * names never make a reason of thousands.
 */
const failingReason = ({ tests, more }: Failing): string => {
  const count = tests.length + more;
  const shown: string[] = [];
  let length = 0;
  for (const name of tests.slice(0, MOST_REASON_TESTS)) {
    const after = length + (shown.length === 0 ? 0 : 2) + name.length;
    if (shown.length > 0 && after > MOST_REASON_NAMES) break;
    shown.push(name);
    length = after;
  }
  const rest = shown.length < count ? ', …' : '';
  return `${testsFailing({ tests, more })}: ${shown.join(', ')}${rest}`;
};

/** The failing tests a reading names: `a, b (and 3 more)`. */
export const failingText = ({ tests, more }: Failing): string =>
  `${tests.join(', ')}${more === 0 ? '' : ` (and ${more} more)`}`;

/**
 * What a started app prints that the start rule takes for a failure: an error of npm's, an uncaught
 * throw, or an `Error:` of any name at the start of a line.
 */
const ERROR_LINE = /^(?:npm ERR!|npm error|Uncaught)|^\s*\w*Error:/;

/** The first error line among the lines of `outputs`, as a reading keeps it, or undefined. */
export const errorLineOf = (...outputs: readonly string[]): string | undefined => {
  for (const output of outputs) {
    const line = output.split('\n').find((each) => ERROR_LINE.test(each));
    if (line !== undefined) return keptName(line.slice(0, 2 * MAX_TEST_NAME_LENGTH));
  }
  return undefined;
};

/** Whether a reading lets the step go on: a skip, or an exit with code 0 that printed no error line. */
export function passed(reading: GravityReading): boolean {
  return (
    reading.result === 'skipped' ||
    (reading.result === 'exited' && reading.exitCode === 0 && reading.errorLine === undefined)
  );
}

/** A check as a reason names it: its name and command, or a literal command alone. */
export const checkName = ({
  check,
  command,
}: {
  check?: CheckName | undefined;
  command: string;
}): string =>
  check === undefined ? `the check "${command}"` : `the check "${check}" (${command})`;

const environment = (summary: string): Ending => ({
  kind: 'blocked',
  blockerKind: 'environment',
  summary,
});

/**
 * A setup, or a lockfile's refresh, that did not pass, named `setup`: no fact about the tree under
 * check, so never a failure along `onFail`, but the attempt's environment, or a cancel at the
 * engine's stop.
 */
function settleSetup(
  reading: Exclude<GravityReading, { result: 'skipped' }>,
  setup: string,
): Ending {
  switch (reading.result) {
    case 'exited':
      return environment(`${setup} failed with exit code ${reading.exitCode}`);
    case 'signaled':
      return environment(`${setup} was ended by ${reading.signal}`);
    case 'killed':
      switch (reading.killed) {
        case 'stopped':
          return { kind: 'cancelled' };
        case 'timed-out':
          return environment(`${setup} did not finish within its timeout or the step's deadline`);
        case 'too-much-output':
          return environment(`${setup} wrote more output than the process runner's limit`);
        default: {
          const unhandled: never = reading.killed;
          throw new Error(`Unhandled kill ${JSON.stringify(unhandled)}`);
        }
      }
    case 'unstarted': {
      const why = lastLine(reading.tail);
      return environment(`${setup} could not start${why === undefined ? '' : `: ${why}`}`);
    }
    default: {
      const unhandled: never = reading;
      throw new Error(`Unhandled reading ${JSON.stringify(unhandled)}`);
    }
  }
}

/** The step's outcome from its readings: the first that did not pass decides. */
export function settleReadings(readings: readonly GravityReading[]): Ending {
  const decisive = readings.find((reading) => !passed(reading));
  if (decisive === undefined) return { kind: 'succeeded', output: null };
  if (decisive.result !== 'skipped' && decisive.setup === true) {
    return settleSetup(decisive, `the setup "${decisive.command}"`);
  }
  // A lockfile a release bump left behind, which Foedrum could not refresh.
  if (decisive.result !== 'skipped' && decisive.lockfile !== undefined) {
    const refresh = `the lockfile ${decisive.lockfile} could not be refreshed: "${decisive.command}"`;
    return settleSetup(decisive, refresh);
  }
  switch (decisive.result) {
    case 'skipped':
      throw new Error('A skipped check passes');
    // The same tree would read the same again: no retry. The command is cut, so a long one never
    // cuts off the count of failing tests after it.
    case 'exited': {
      const { failing } = decisive;
      if (failing === undefined) {
        const reason = `${checkName(decisive)} failed with exit code ${decisive.exitCode}`;
        return { kind: 'failed', retryable: false, reason };
      }
      const check = checkName({ ...decisive, command: shortCommand(decisive.command) });
      const reason = `${check} failed with exit code ${decisive.exitCode}: ${failingReason(failing)}`;
      return { kind: 'failed', retryable: false, reason };
    }
    // A crash of the code under check is a failure of the tree, as an exit code is.
    case 'signaled': {
      const reason = `${checkName(decisive)} was ended by ${decisive.signal}`;
      return { kind: 'failed', retryable: false, reason };
    }
    case 'killed':
      switch (decisive.killed) {
        case 'stopped':
          return { kind: 'cancelled' };
        // No fact about the tree: the laptop may have been busy. Tried again, then Stuck, never
        // along onFail.
        case 'timed-out': {
          const reason = `${checkName(decisive)} did not finish within the step's deadline`;
          return { kind: 'failed', retryable: true, reason, timedOut: true };
        }
        // Another attempt would write as much again; a human makes the check quieter.
        case 'too-much-output':
          return environment(
            `${checkName(decisive)} wrote more output than the process runner's limit`,
          );
        default: {
          const unhandled: never = decisive.killed;
          throw new Error(`Unhandled kill ${JSON.stringify(unhandled)}`);
        }
      }
    // A missing shell or program: another attempt would meet the same environment.
    case 'unstarted': {
      const why = lastLine(decisive.tail);
      return environment(
        `${checkName(decisive)} could not start${why === undefined ? '' : `: ${why}`}`,
      );
    }
    default: {
      const unhandled: never = decisive;
      throw new Error(`Unhandled reading ${JSON.stringify(unhandled)}`);
    }
  }
}
