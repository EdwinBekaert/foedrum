// npm run check's runner, with the process runner injected; the real steps run in every
// `npm run check` and in CI.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { Affected } from '../../scripts/affected-tests/core.ts';
import {
  type CheckOptions,
  checkMode,
  checkSteps,
  fitsCommandLine,
  runCheck,
  stepDeadlineMs,
  TEST_COMMAND,
  TEST_GLOB,
} from '../../scripts/check.ts';
import type { ReadText } from '../../scripts/deps-sync.ts';
import type { ProcessOutcome, RunOptions, RunProcess } from '../../scripts/process-runner.ts';
import { manyFiles } from '../helpers/many-test-files.ts';

const execPath = '/usr/local/bin/node';
const npmCli = '/usr/local/lib/node_modules/npm/bin/npm-cli.js';
const env = { npm_execpath: npmCli };
const cwd = '/work/tree';

// The checkout at cwd, read through the injected reader: its package.json, its lock file and,
// unless it is undefined, npm's record of what it installed.
const lock = JSON.stringify({
  packages: {
    '': { name: 'foedrum' },
    'node_modules/zod': { version: '4.6.5', integrity: 'sha512-z' },
  },
});
const installed = (version: string): string =>
  JSON.stringify({ packages: { 'node_modules/zod': { version, integrity: 'sha512-z' } } });
const checkout =
  (record: string | undefined): ReadText =>
  async (path) =>
    ({
      [join(cwd, 'package.json')]: '{}',
      [join(cwd, 'package-lock.json')]: lock,
      [join(cwd, 'node_modules', '.package-lock.json')]: record,
    })[path];
const upToDate = checkout(installed('4.6.5'));

// A fake process runner whose processes finish only when the test says so.
const pendingProcesses = () => {
  const calls: {
    file: string;
    args: string[];
    cwd: string;
    options: RunOptions | undefined;
    finish: (o: ProcessOutcome) => void;
    reject: (error: Error) => void;
  }[] = [];
  const runProcess: RunProcess = (file, args, cwd, options) =>
    new Promise((finish, reject) => {
      calls.push({ file, args, cwd, options, finish, reject });
    });
  return { calls, runProcess };
};

// Runs the check with the fake runner, then finishes the steps in the given order (by index)
// with the given outcomes (an Error makes the runner reject), and returns the exit code and
// everything written.
const check = async (
  outcomes: (ProcessOutcome | Error)[],
  order = outcomes.map((_, index) => index),
) => {
  const { calls, runProcess } = pendingProcesses();
  let written = '';
  // A rejection comes back as the exit code, so the test's assertions report it; caught at once,
  // since it may come while later steps are still being finished.
  const done = runCheck({
    env,
    execPath,
    runProcess,
    cwd,
    read: upToDate,
    write: (text) => {
      written += text;
    },
  }).catch((error: unknown) => error);
  for (const index of order) {
    await new Promise((resolve) => setImmediate(resolve));
    const call = calls[index];
    // A step that never started would leave runCheck waiting forever; fail here instead.
    assert.ok(call, `step ${index} was not started`);
    const outcome = outcomes[index] as ProcessOutcome | Error;
    if (outcome instanceof Error) call.reject(outcome);
    else call.finish(outcome);
  }
  return { exitCode: await done, written, calls };
};

const green = (output: string): ProcessOutcome => ({ exitCode: 0, output });
const labels = (): string[] => checkSteps(npmCli).map(({ label }) => label);

describe('checkSteps', () => {
  it('are the typecheck, lint, tests and the six guards, npm scripts through npm_execpath', () => {
    assert.deepEqual(checkSteps(npmCli), [
      { label: 'npm run typecheck', args: [npmCli, 'run', 'typecheck'] },
      { label: 'npm run lint', args: [npmCli, 'run', 'lint'] },
      { label: 'npm test', args: [npmCli, 'test'] },
      { label: 'node scripts/check-test-layers.ts', args: ['scripts/check-test-layers.ts'] },
      { label: 'node scripts/check-import-cycles.ts', args: ['scripts/check-import-cycles.ts'] },
      {
        label: 'node scripts/check-deps.ts --offline',
        args: ['scripts/check-deps.ts', '--offline'],
      },
      { label: 'node scripts/check-adr-numbers.ts', args: ['scripts/check-adr-numbers.ts'] },
      {
        label: 'node scripts/check-house-yeast-rules.ts',
        args: ['scripts/check-house-yeast-rules.ts'],
      },
      {
        label: 'node scripts/check-sentence-lines.ts',
        args: ['scripts/check-sentence-lines.ts'],
      },
    ]);
  });

  it('keeps the sentence lines check in the push gate, which runs no tests (#1403)', () => {
    assert.deepEqual(
      checkSteps(npmCli, { kind: 'none' }).filter(({ label }) => /sentence-lines/.test(label)),
      [
        {
          label: 'node scripts/check-sentence-lines.ts',
          args: ['scripts/check-sentence-lines.ts'],
        },
      ],
    );
  });

  it('keeps the session rule files check in the push gate, which runs no tests (#1380)', () => {
    assert.deepEqual(
      checkSteps(npmCli, { kind: 'none' }).filter(({ label }) => /house-yeast/.test(label)),
      [
        {
          label: 'node scripts/check-house-yeast-rules.ts',
          args: ['scripts/check-house-yeast-rules.ts'],
        },
      ],
    );
  });
});

// The test command of npm test, without coverage and without its glob.
const testRun = [
  'scripts/with-checkout-tmp.ts',
  '--import',
  './scripts/test-cpu-time.ts',
  '--test',
  '--test-timeout=300000',
  '--test-reporter=./scripts/spec-reporter.ts',
  '--test-reporter-destination=stdout',
  '--test-reporter=./scripts/test-budget-reporter.ts',
  '--test-reporter-destination=stdout',
];
const testStepOf = (steps: { label: string; args: string[] }[]) =>
  steps.filter(
    ({ label }) =>
      !/typecheck|lint|check-test-layers|check-import-cycles|check-deps|check-adr-numbers|check-house-yeast-rules|check-sentence-lines/.test(
        label,
      ),
  );

describe('checkSteps for the test files a change reaches', () => {
  it('runs the files the change reaches with the test command, without coverage', () => {
    assert.deepEqual(
      testStepOf(
        checkSteps(npmCli, {
          kind: 'some',
          files: ['test/unit/a.test.ts', 'test/chaos/b.test.ts'],
        }),
      ),
      [
        {
          label: 'node --test (2 test files the change reaches)',
          args: [...testRun, 'test/unit/a.test.ts', 'test/chaos/b.test.ts'],
        },
      ],
    );
    assert.equal(
      testStepOf(checkSteps(npmCli, { kind: 'some', files: ['test/unit/a.test.ts'] }))[0]?.label,
      'node --test (1 test file the change reaches)',
    );
  });

  it('runs every test file without coverage when the change reaches them all', () => {
    assert.deepEqual(testStepOf(checkSteps(npmCli, { kind: 'all', why: 'package.json changed' })), [
      {
        label: 'node --test (every test file, without coverage)',
        args: [...testRun, 'test/{unit,property,chaos}/**/*.test.ts'],
      },
    ]);
  });

  // node's coverage of the files run, as LCOV, for a check step's uncovered-line check.
  const lcov = [
    '--experimental-test-coverage',
    '--test-reporter=lcov',
    '--test-reporter-destination=lcov.info',
  ];

  it('writes the coverage of the files the change reaches to lcov.info, without thresholds, when asked (ADR 0242)', () => {
    const files = ['test/unit/a.test.ts'];
    assert.deepEqual(testStepOf(checkSteps(npmCli, { kind: 'some', files }, true)), [
      {
        label: 'node --test (1 test file the change reaches, with its coverage in lcov.info)',
        args: [...testRun, ...lcov, ...files],
      },
    ]);
  });

  it('writes the coverage of every test file to lcov.info when the change reaches them all and it is asked (ADR 0242)', () => {
    assert.deepEqual(
      testStepOf(checkSteps(npmCli, { kind: 'all', why: 'package.json changed' }, true)),
      [
        {
          label: 'node --test (every test file, with its coverage in lcov.info)',
          args: [...testRun, ...lcov, 'test/{unit,property,chaos}/**/*.test.ts'],
        },
      ],
    );
  });

  it('runs every test file when the files the change reaches would pass the command-line limit (#1856)', () => {
    const [step, ...more] = testStepOf(
      checkSteps(npmCli, { kind: 'some', files: manyFiles(1000) }),
    );
    assert.deepEqual(more, []);
    assert.equal(step?.label, 'node --test (every test file, without coverage)');
    assert.deepEqual(step?.args, [...testRun, 'test/{unit,property,chaos}/**/*.test.ts']);
    assert.ok((step?.args.join(' ').length ?? Infinity) < 32_767);
  });

  it('runs every test file with its coverage when the long list asks for coverage (#1856)', () => {
    assert.deepEqual(
      testStepOf(checkSteps(npmCli, { kind: 'some', files: manyFiles(1000) }, true)),
      [
        {
          label: 'node --test (every test file, with its coverage in lcov.info)',
          args: [...testRun, ...lcov, 'test/{unit,property,chaos}/**/*.test.ts'],
        },
      ],
    );
  });

  it('still runs the files the change reaches when their command line fits (#1856)', () => {
    const files = manyFiles(300);
    assert.deepEqual(testStepOf(checkSteps(npmCli, { kind: 'some', files }))[0]?.args, [
      ...testRun,
      ...files,
    ]);
  });

  // A test file name of `length` characters.
  const fileOf = (length: number): string => `test/unit/${'a'.repeat(length - 18)}.test.ts`;
  // The last argument of the test step for one reached file after `command`, at the longest name
  // that fits after it and one character longer; both names fit 30,000 on their own.
  const lastArgsAtTheLimit = (command: string[], lcov: boolean): (string | undefined)[] => {
    const longest = 30_000 - command.join(' ').length - 1;
    return [longest, longest + 1].map((length) =>
      testStepOf(checkSteps(npmCli, { kind: 'some', files: [fileOf(length)] }, lcov))[0]?.args.at(
        -1,
      ),
    );
  };

  it("counts the test command's own arguments in the limit (review of #1857)", () => {
    const longest = 30_000 - testRun.join(' ').length - 1;
    assert.deepEqual(lastArgsAtTheLimit(testRun, false), [fileOf(longest), TEST_GLOB]);
  });

  it('counts the coverage options in the limit when it is asked for coverage (review of #1857)', () => {
    const command = [...testRun, ...lcov];
    const longest = 30_000 - command.join(' ').length - 1;
    assert.deepEqual(lastArgsAtTheLimit(command, true), [fileOf(longest), TEST_GLOB]);
  });

  it('has no test step with --no-tests, and keeps the others', () => {
    assert.deepEqual(
      checkSteps(npmCli, { kind: 'none' }).map(({ label }) => label),
      [
        'npm run typecheck',
        'npm run lint',
        'node scripts/check-test-layers.ts',
        'node scripts/check-import-cycles.ts',
        'node scripts/check-deps.ts --offline',
        'node scripts/check-adr-numbers.ts',
        'node scripts/check-house-yeast-rules.ts',
        'node scripts/check-sentence-lines.ts',
      ],
    );
  });

  it('has no test step when the change reaches no test file, and keeps the others', () => {
    assert.deepEqual(
      checkSteps(npmCli, { kind: 'some', files: [] }).map(({ label }) => label),
      [
        'npm run typecheck',
        'npm run lint',
        'node scripts/check-test-layers.ts',
        'node scripts/check-import-cycles.ts',
        'node scripts/check-deps.ts --offline',
        'node scripts/check-adr-numbers.ts',
        'node scripts/check-house-yeast-rules.ts',
        'node scripts/check-sentence-lines.ts',
      ],
    );
  });
});

// Windows refuses a command line past 32,767 characters with ENAMETOOLONG before node starts; the
// limit leaves room for node's own path and quotes, and is the same on every platform (#1856).
describe('fitsCommandLine', () => {
  it('lets arguments of 30000 characters joined through', () => {
    assert.equal(fitsCommandLine(['a'.repeat(30_000)]), true);
  });

  it('refuses arguments of 30001 characters joined', () => {
    assert.equal(fitsCommandLine(['a'.repeat(30_001)]), false);
  });

  it('counts the space between two arguments', () => {
    assert.equal(fitsCommandLine(['a'.repeat(14_999), 'b'.repeat(15_000)]), true);
    assert.equal(fitsCommandLine(['a'.repeat(15_000), 'b'.repeat(15_000)]), false);
  });
});

// The check runs the files a change reaches with npm test's own command, so the two must not
// drift apart: the same preload and reporters, coverage only in npm test.
describe("npm test's script", () => {
  const { scripts } = JSON.parse(
    readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf8'),
  ) as { scripts: Record<string, string> };
  const words = (scripts.test ?? '').split(' ');

  it("is the check's test command with coverage and its thresholds, over every test file", () => {
    const coverage = (word: string) => /^--(?:experimental-)?test-coverage/.test(word);
    assert.deepEqual(
      words.filter((word) => !coverage(word)),
      ['node', ...TEST_COMMAND, `"${TEST_GLOB}"`],
    );
    assert.deepEqual(
      words.filter(coverage).map((word) => word.split('=')[0]),
      [
        '--experimental-test-coverage',
        '--test-coverage-lines',
        '--test-coverage-branches',
        '--test-coverage-functions',
      ],
    );
  });
});

describe('checkMode', () => {
  const affected = async (): Promise<Affected> => ({ kind: 'some', files: [] });

  it('runs every test file with coverage with --all, finding no change', () => {
    assert.deepEqual(checkMode(['--all'], affected), {});
  });

  it('finds the test files the change reaches without --all', () => {
    assert.deepEqual(checkMode([], affected), { affected });
  });

  it('runs no tests with --no-tests, finding no change', () => {
    assert.deepEqual(checkMode(['--no-tests'], affected), { noTests: true });
  });

  const sha = 'a'.repeat(40);

  it('finds the test files the change since --base reaches (ADR 0242)', async () => {
    const asked: (string | undefined)[] = [];
    const mode = checkMode(['--base', sha], async (base) => {
      asked.push(base);
      return { kind: 'some', files: [] };
    });
    await mode.affected?.();
    assert.deepEqual(asked, [sha]);
  });

  it('refuses --base with --all or --no-tests, which find no change (ADR 0242)', () => {
    assert.throws(() => checkMode(['--all', '--base', sha], affected), /--base and --all/);
    assert.throws(
      () => checkMode(['--no-tests', '--base', sha], affected),
      /--base and --no-tests/,
    );
  });

  it('asks for the coverage of the files it runs with --base, which a check step reads (ADR 0242)', () => {
    assert.equal(checkMode(['--base', sha], affected).lcov, true);
  });

  it('refuses a --base that is not a full commit id (ADR 0242)', () => {
    for (const base of ['main', 'a'.repeat(39), `${'a'.repeat(40)}x`, `--output=${sha}`]) {
      assert.throws(
        () => checkMode([`--base=${base}`], affected),
        /--base must be a full commit id/,
      );
    }
  });

  it('takes a --base of 64 hexadecimal characters, a SHA-256 commit id (ADR 0242)', async () => {
    const long = 'b'.repeat(64);
    const asked: (string | undefined)[] = [];
    const mode = checkMode([`--base=${long}`], async (base) => {
      asked.push(base);
      return { kind: 'some', files: [] };
    });
    await mode.affected?.();
    assert.deepEqual(asked, [long]);
  });

  it('refuses a --base in capitals or longer than a SHA-256 commit id (ADR 0242)', () => {
    for (const base of ['A'.repeat(40), 'a'.repeat(65)]) {
      assert.throws(
        () => checkMode([`--base=${base}`], affected),
        /--base must be a full commit id/,
      );
    }
  });

  it('refuses --no-tests with --all', () => {
    assert.throws(() => checkMode(['--all', '--no-tests'], affected), /--all and --no-tests/);
  });

  it('refuses an argument it does not know', () => {
    assert.throws(() => checkMode(['--al'], affected), /Unknown option '--al'/);
  });
});

describe('runCheck with the test files a change reaches', () => {
  const run = async (affected: () => Promise<Affected>) => {
    const calls: string[][] = [];
    const runProcess: RunProcess = async (_file, args) => {
      calls.push(args);
      return green('');
    };
    let written = '';
    const exitCode = await runCheck({
      env,
      execPath,
      runProcess,
      cwd,
      read: upToDate,
      write: (text) => {
        written += text;
      },
      affected,
    });
    return { exitCode, written, calls };
  };

  it('passes the coverage it is asked for on to the test step (ADR 0242)', async () => {
    const calls: string[][] = [];
    const runProcess: RunProcess = async (_file, args) => {
      calls.push(args);
      return green('');
    };
    await runCheck({
      env,
      execPath,
      runProcess,
      cwd,
      read: upToDate,
      write: () => {},
      affected: async () => ({ kind: 'some', files: ['test/unit/a.test.ts'] }),
      lcov: true,
    });
    const test = calls.find((args) => args.includes('test/unit/a.test.ts'));
    assert.ok(test?.includes('--test-reporter-destination=lcov.info'), JSON.stringify(calls));
  });

  it('runs the files the change reaches and names them first', async () => {
    const files = ['test/unit/a.test.ts', 'test/unit/b.test.ts'];
    const { exitCode, written, calls } = await run(async () => ({ kind: 'some', files }));
    assert.equal(exitCode, 0);
    assert.ok(
      written.startsWith(
        'Test files the change reaches (2):\n  test/unit/a.test.ts\n  test/unit/b.test.ts\n',
      ),
      written,
    );
    assert.deepEqual(
      calls.filter((args) => args[0] === 'scripts/with-checkout-tmp.ts'),
      [[...testRun, ...files]],
    );
    assert.ok(!calls.some((args) => args.includes('test')), 'npm test ran');
  });

  it('says why every test file runs when the files the change reaches pass the command-line limit (#1856)', async () => {
    const { exitCode, written, calls } = await run(async () => ({
      kind: 'some',
      files: manyFiles(1000),
    }));
    assert.equal(exitCode, 0);
    assert.ok(
      written.startsWith(
        'Every test file runs, without coverage: the 1000 test files the change reaches make a command line longer than 30000 characters\n',
      ),
      written.slice(0, 300),
    );
    assert.deepEqual(
      calls.filter((args) => args[0] === 'scripts/with-checkout-tmp.ts'),
      [[...testRun, 'test/{unit,property,chaos}/**/*.test.ts']],
    );
  });

  it('says every test file runs with its coverage when --base asks for coverage (review of #1857)', async () => {
    let written = '';
    await runCheck({
      env,
      execPath,
      runProcess: async () => green(''),
      cwd,
      read: upToDate,
      write: (text) => {
        written += text;
      },
      affected: async () => ({ kind: 'some', files: manyFiles(1000) }),
      lcov: true,
    });
    assert.ok(
      written.startsWith(
        'Every test file runs, with its coverage in lcov.info: the 1000 test files the change reaches make a command line longer than 30000 characters\n',
      ),
      written.slice(0, 300),
    );
  });

  it('says no test file is reached and runs the other steps', async () => {
    const { exitCode, written, calls } = await run(async () => ({ kind: 'some', files: [] }));
    assert.equal(exitCode, 0);
    assert.ok(written.startsWith('No test file reached by the change.\n'), written);
    assert.equal(calls.length, 8);
  });

  it('runs every test file without coverage when the change reaches them all, saying why', async () => {
    const { written, calls } = await run(async () => ({
      kind: 'all',
      why: 'package.json changed',
    }));
    assert.ok(
      written.startsWith('Every test file runs, without coverage: package.json changed\n'),
      written,
    );
    assert.deepEqual(
      calls.filter((args) => args[0] === 'scripts/with-checkout-tmp.ts'),
      [[...testRun, 'test/{unit,property,chaos}/**/*.test.ts']],
    );
  });

  it('runs no tests with --no-tests, saying CI runs them, without reading the change', async () => {
    const calls: string[][] = [];
    const runProcess: RunProcess = async (_file, args) => {
      calls.push(args);
      return green('');
    };
    let written = '';
    const exitCode = await runCheck({
      env,
      execPath,
      runProcess,
      cwd,
      read: upToDate,
      write: (text) => {
        written += text;
      },
      affected: async () => {
        throw new Error('the change was read');
      },
      noTests: true,
    });
    assert.equal(exitCode, 0);
    assert.ok(
      written.startsWith('No tests run here: CI runs them (npm run check -- --all).\n'),
      written,
    );
    assert.deepEqual(
      calls,
      checkSteps(npmCli, { kind: 'none' }).map(({ args }) => args),
    );
  });

  it('runs every test file when the change cannot be read, with the error', async () => {
    const { written } = await run(async () => {
      throw new Error('git is missing');
    });
    assert.ok(
      written.startsWith(
        'Every test file runs, without coverage: the change could not be read: git is missing\n',
      ),
      written,
    );
  });
});

describe('runCheck', () => {
  const allGreen = (): ProcessOutcome[] => labels().map((label) => green(`${label} ok\n`));

  it('starts every step before any finishes, with this node in the given directory', async () => {
    const { calls, runProcess } = pendingProcesses();
    const done = runCheck({ env, execPath, runProcess, cwd, read: upToDate, write: () => {} });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(
      calls.map(({ file, args, cwd }) => ({ file, args, cwd })),
      checkSteps(npmCli).map(({ args }) => ({ file: execPath, args, cwd })),
    );
    for (const call of calls) call.finish(green(''));
    assert.equal(await done, 0);
  });

  it('lowers its priority before it starts a step, so every step inherits it', async () => {
    const { calls, runProcess } = pendingProcesses();
    const startedWhenLowered: number[] = [];
    const done = runCheck({
      env,
      execPath,
      runProcess,
      cwd,
      read: upToDate,
      write: () => {},
      lowerPriority: () => startedWhenLowered.push(calls.length),
    });
    await new Promise((resolve) => setImmediate(resolve));
    for (const call of calls) call.finish(green(''));
    assert.equal(await done, 0);
    assert.deepEqual(startedWhenLowered, [0]);
  });

  it('passes when every step exits 0', async () => {
    const { exitCode } = await check(allGreen());
    assert.equal(exitCode, 0);
  });

  it('writes each step under its label in step order, whatever order they finish in', async () => {
    const { written } = await check(allGreen(), [8, 7, 6, 5, 4, 2, 0, 3, 1]);
    const expected = labels()
      .map((label) => `> ${label}\n${label} ok\n`)
      .join('');
    assert.equal(written.slice(0, expected.length), expected);
  });

  it('ends output that lacks one with a newline', async () => {
    const { written } = await check(labels().map(() => green('no newline')));
    assert.match(written, /^> npm run typecheck\nno newline\n> npm run lint\n/);
  });

  for (const [name, failed] of [
    ['exits non-zero', { exitCode: 2, output: 'not ok 1 - café\n' }],
    ['could not start or was killed', { exitCode: null, output: 'spawn ENOENT' }],
  ] as const) {
    it(`fails when a step ${name}, keeping every step's output and naming the failed one`, async () => {
      const outcomes = allGreen();
      outcomes[2] = failed;
      const { exitCode, written } = await check(outcomes);
      assert.equal(exitCode, 1);
      for (const label of labels()) assert.ok(written.includes(`> ${label}\n`), label);
      assert.ok(written.includes(failed.output));
      assert.match(written, /✖ npm run check failed: npm test\n$/);
    });
  }

  it('writes a passing step as soon as it and the steps before it are done', async () => {
    const { calls, runProcess } = pendingProcesses();
    let written = '';
    const done = runCheck({
      env,
      execPath,
      runProcess,
      cwd,
      read: upToDate,
      write: (text) => {
        written += text;
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    calls[0]?.finish(green('types ok\n'));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(written, '> npm run typecheck\ntypes ok\n');
    for (const call of calls.slice(1)) call.finish(green(''));
    assert.equal(await done, 0);
  });

  it('writes only the label for a step without output', async () => {
    const { written } = await check(labels().map(() => green('')));
    assert.equal(
      written,
      labels()
        .map((label) => `> ${label}\n`)
        .join(''),
    );
  });

  // The local gate shows only the end of the output, so a failure must not scroll out of it.
  it('writes the failed steps last, just before the summary, after the passing ones', async () => {
    const outcomes = allGreen();
    outcomes[0] = { exitCode: 2, output: 'error TS2322\n' };
    const { written } = await check(outcomes);
    assert.match(written, /^> npm run lint\n/);
    assert.match(
      written,
      /\n> npm run typecheck\nerror TS2322\n✖ npm run check failed: npm run typecheck\n$/,
    );
  });

  it('counts a step whose runner rejects as failed, with the error, and keeps the others', async () => {
    const outcomes: (ProcessOutcome | Error)[] = allGreen();
    outcomes[1] = new Error('spawn EINVAL');
    const { exitCode, written } = await check(outcomes);
    assert.equal(exitCode, 1);
    for (const label of labels()) assert.ok(written.includes(`> ${label}\n`), label);
    assert.match(written, /> npm run lint\n.*spawn EINVAL/);
    assert.match(written, /✖ npm run check failed: npm run lint\n$/);
  });

  it('names every failed step', async () => {
    const outcomes = allGreen();
    outcomes[0] = { exitCode: 1, output: '' };
    outcomes[3] = { exitCode: 1, output: '' };
    const { written } = await check(outcomes);
    assert.match(
      written,
      /✖ npm run check failed: npm run typecheck, node scripts\/check-test-layers\.ts\n$/,
    );
  });

  // The local gate's hook ends after 600 s, without killing the steps or showing their output.
  it('gives every step a deadline well before the gate gives up on the check', async () => {
    const { calls, runProcess } = pendingProcesses();
    const done = runCheck({ env, execPath, runProcess, cwd, read: upToDate, write: () => {} });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.length, labels().length);
    for (const { options } of calls) {
      const timeoutMs = options?.timeoutMs;
      assert.ok(timeoutMs !== undefined && timeoutMs > 0 && timeoutMs <= 300_000, `${timeoutMs}`);
    }
    for (const call of calls) call.finish(green(''));
    assert.equal(await done, 0);
  });

  it("gives every step the check's own deadline and stop signal", async () => {
    const { calls, runProcess } = pendingProcesses();
    const stop = new AbortController();
    const done = runCheck({
      env,
      execPath,
      runProcess,
      cwd,
      read: upToDate,
      write: () => {},
      stepTimeoutMs: 90_000,
      signal: stop.signal,
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(
      calls.map(({ options }) => options),
      labels().map(() => ({ timeoutMs: 90_000, signal: stop.signal })),
    );
    for (const call of calls) call.finish(green(''));
    assert.equal(await done, 0);
  });

  for (const [killed, reason] of [
    ['timed-out', 'timed out after 90 s'],
    ['stopped', 'stopped'],
  ] as const) {
    it(`fails a step the runner killed (${killed}), naming why, and keeps its output`, async () => {
      const { calls, runProcess } = pendingProcesses();
      let written = '';
      const done = runCheck({
        env,
        execPath,
        runProcess,
        cwd,
        read: upToDate,
        write: (text) => {
          written += text;
        },
        stepTimeoutMs: 90_000,
      });
      await new Promise((resolve) => setImmediate(resolve));
      calls.forEach((call, index) => {
        if (index === 2) call.finish({ exitCode: null, output: '▶ suite\n', killed });
        else call.finish(green(''));
      });
      assert.equal(await done, 1);
      assert.match(written, new RegExp(`\\n> npm test\\n▶ suite\\n${reason}\\n`));
      assert.match(written, new RegExp(`✖ npm run check failed: npm test \\(${reason}\\)\\n$`));
    });
  }

  // A worktree without node_modules of its own would otherwise run every step against the
  // packages of the checkout above it.
  for (const [name, record, reason] of [
    ['missing', undefined, 'node_modules/.package-lock.json is missing'],
    [
      'stale',
      installed('4.6.4'),
      'node_modules/zod 4.6.4 is installed, package-lock.json has 4.6.5',
    ],
  ] as const) {
    it(`fails at once with the gate's line when node_modules is ${name}, starting no step`, async () => {
      // Steps that finish at once, so a check that starts them anyway ends, and fails here.
      const calls: string[][] = [];
      const runProcess: RunProcess = async (_file, args) => {
        calls.push(args);
        return green('');
      };
      let written = '';
      const exitCode = await runCheck({
        env,
        execPath,
        runProcess,
        cwd,
        read: checkout(record),
        write: (text) => {
          written += text;
        },
      });
      assert.equal(exitCode, 1);
      assert.equal(
        written,
        `node_modules is out of date with package-lock.json (${reason}); run npm ci\n`,
      );
      assert.deepEqual(calls, []);
    });
  }

  it('fails for a worktree without node_modules even when the checkout above it is up to date', async () => {
    const worktree = join(cwd, '.claude', 'worktrees', '86-slug');
    const calls: string[][] = [];
    const runProcess: RunProcess = async (_file, args) => {
      calls.push(args);
      return green('');
    };
    let written = '';
    const exitCode = await runCheck({
      env,
      execPath,
      runProcess,
      cwd: worktree,
      read: async (path) =>
        ({
          [join(worktree, 'package.json')]: '{}',
          [join(worktree, 'package-lock.json')]: lock,
        })[path] ?? (await upToDate(path)),
      write: (text) => {
        written += text;
      },
    });
    assert.equal(exitCode, 1);
    assert.equal(
      written,
      'node_modules is out of date with package-lock.json (node_modules/.package-lock.json is missing); run npm ci\n',
    );
    assert.deepEqual(calls, []);
  });

  for (const [name, badEnv] of [
    ['missing', {}],
    ['empty', { npm_execpath: '' }],
  ] as const) {
    it(`fails without starting a process when npm_execpath is ${name}`, async () => {
      const { calls, runProcess } = pendingProcesses();
      let written = '';
      const exitCode = await runCheck({
        env: badEnv,
        execPath,
        runProcess,
        cwd,
        read: upToDate,
        write: (text) => {
          written += text;
        },
      });
      assert.equal(exitCode, 1);
      assert.match(written, /npm_execpath is not set: run this as `npm run check`/);
      assert.deepEqual(calls, []);
    });
  }
});

// CI's full run (`npm run check -- --all`) takes up to 300 s for the suite alone, and the run
// alone of a file over the test budget comes on top (ADR 0089): its steps get a longer deadline,
// well inside the CI job's 20 minutes. A local run keeps 300 s.
describe('the step deadline per mode (#1713)', () => {
  const ci = { ...env, CI: 'true' };

  // The deadline each step of a run in `checkEnv` was given, before any step ends.
  const deadlinesOf = async (checkEnv: NodeJS.ProcessEnv, options: Partial<CheckOptions> = {}) => {
    const { calls, runProcess } = pendingProcesses();
    const done = runCheck({
      env: checkEnv,
      execPath,
      runProcess,
      cwd,
      read: upToDate,
      write: () => {},
      ...options,
    });
    await new Promise((resolve) => setImmediate(resolve));
    const deadlines = calls.map(({ options: given }) => given?.timeoutMs);
    for (const call of calls) call.finish(green(''));
    assert.equal(await done, 0);
    return deadlines;
  };

  // Room for a suite of 290 s, 90 s of runs alone and one more run alone of 60 s: 440 s.
  const CI_STEP_DEADLINE_MS = 600_000;

  describe('stepDeadlineMs', () => {
    it("gives CI's full run a deadline of 600 s, which fits today's suite with its runs alone", () => {
      assert.equal(stepDeadlineMs({ CI: 'true' }, { kind: 'coverage' }), CI_STEP_DEADLINE_MS);
    });

    it('keeps 300 s for the full run outside CI', () => {
      assert.equal(stepDeadlineMs({}, { kind: 'coverage' }), 300_000);
    });

    it('keeps 300 s for the push gate, which runs no tests, even with CI set', () => {
      assert.equal(stepDeadlineMs({ CI: 'true' }, { kind: 'none' }), 300_000);
    });

    it('reads an empty CI as unset, as the budget reporter does', () => {
      assert.equal(stepDeadlineMs({ CI: '' }, { kind: 'coverage' }), 300_000);
    });
  });

  it("gives every step of CI's full run the longer deadline", async () => {
    const deadlines = await deadlinesOf(ci);
    assert.equal(deadlines.length, labels().length);
    assert.ok(
      deadlines.every((ms) => ms === deadlines[0]),
      `${deadlines}`,
    );
    assert.equal(deadlines[0], CI_STEP_DEADLINE_MS);
  });

  it('names the longer deadline when it kills a step of the full run in CI', async () => {
    const { calls, runProcess } = pendingProcesses();
    let written = '';
    const done = runCheck({
      env: ci,
      execPath,
      runProcess,
      cwd,
      read: upToDate,
      write: (text) => {
        written += text;
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    const ms = calls[2]?.options?.timeoutMs;
    assert.equal(ms, CI_STEP_DEADLINE_MS);
    calls.forEach((call, index) => {
      if (index === 2) call.finish({ exitCode: null, output: '', killed: 'timed-out' });
      else call.finish(green(''));
    });
    assert.equal(await done, 1);
    assert.match(
      written,
      new RegExp(
        `✖ npm run check failed: npm test \\(timed out after ${(ms ?? 0) / 1000} s\\)\\n$`,
      ),
    );
  });

  describe('regression', () => {
    it('gives every step of a local full run 300 s', async () => {
      const deadlines = await deadlinesOf(env);
      assert.deepEqual(
        deadlines,
        labels().map(() => 300_000),
      );
    });

    it("gives every step of the push gate's check 300 s, even with CI set", async () => {
      const deadlines = await deadlinesOf(ci, { noTests: true });
      assert.ok(deadlines.length > 0);
      assert.deepEqual(
        deadlines,
        deadlines.map(() => 300_000),
      );
    });
  });
});
