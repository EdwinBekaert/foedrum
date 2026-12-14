// What scripts/test-changed.ts runs: the test files the change since --base reaches, as npm run
// check picks them, with a TAP report and LCOV in .foedrum/tmp and no coverage thresholds.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Affected } from '../../scripts/affected-tests/core.ts';
import { TEST_COMMAND, TEST_GLOB } from '../../scripts/check.ts';
import {
  planTestChanged,
  runPlannedTests,
  untestedChangedLines,
} from '../../scripts/test-changed/core.ts';
import { parseLcov } from '../../src/formats/lcov.ts';
import { parseTap } from '../../src/formats/tap.ts';
import { manyFiles } from '../helpers/many-test-files.ts';

const SHA1 = 'a'.repeat(40);
const SHA256 = '0123456789abcdef'.repeat(4);

const some = (...files: string[]): Affected => ({ kind: 'some', files });
const everything: Affected = { kind: 'all', why: 'package.json changed' };

const planFor = (affected: Affected, argv = ['--base', SHA1]) =>
  planTestChanged(argv, async () => affected);

// The arguments of a run; fails when the plan runs no tests.
const argsFor = async (affected: Affected): Promise<string[]> => {
  const plan = await planFor(affected);
  assert.ok(plan.kind === 'run', `expected a run, got ${plan.kind}`);
  return plan.args;
};

// Each --test-reporter with the --test-reporter-destination that goes with it, in order, as node
// pairs them.
const reportersOf = (args: string[]): Map<string, string | undefined> => {
  const after = (prefix: string): string[] =>
    args.filter((arg) => arg.startsWith(prefix)).map((arg) => arg.slice(prefix.length));
  const names = after('--test-reporter=');
  const destinations = after('--test-reporter-destination=');
  assert.equal(destinations.length, names.length, 'each reporter needs a destination of its own');
  return new Map(names.map((name, index) => [name, destinations[index]]));
};

describe('planTestChanged for the files a change reaches', () => {
  it('runs the files the change reaches, after the options and no other file', async () => {
    const files = ['test/unit/a.test.ts', 'test/chaos/b.test.ts'];
    const args = await argsFor(some(...files));
    assert.deepEqual(args.slice(-files.length), files);
    assert.equal(args.includes(TEST_GLOB), false);
    assert.equal(args.filter((arg) => arg.endsWith('.test.ts')).length, files.length);
  });

  it('runs a single file the change reaches', async () => {
    const args = await argsFor(some('test/unit/only.test.ts'));
    assert.equal(args.at(-1), 'test/unit/only.test.ts');
    assert.equal(args.filter((arg) => arg.endsWith('.test.ts')).length, 1);
  });

  it('asks which files the change since the base reaches, with the base it was given', async () => {
    const asked: string[] = [];
    await planTestChanged(['--base', SHA1], async (base) => {
      asked.push(base);
      return some('test/unit/a.test.ts');
    });
    assert.deepEqual(asked, [SHA1]);
  });

  it('asks with the merged base it was given beside the base (ADR 1834)', async () => {
    const merged = 'b'.repeat(40);
    const asked: (string | undefined)[][] = [];
    await planTestChanged(['--base', SHA1, '--merged', merged], async (base, _reach, by) => {
      asked.push([base, by]);
      return some('test/unit/a.test.ts');
    });
    assert.deepEqual(asked, [[SHA1, merged]]);
  });

  it('asks with no merged base when it was given none (ADR 1834)', async () => {
    const asked: (string | undefined)[] = [];
    await planTestChanged(['--base', SHA1], async (_base, _reach, by) => {
      asked.push(by);
      return some('test/unit/a.test.ts');
    });
    assert.deepEqual(asked, [undefined]);
  });

  it('accepts a base that is a full SHA-256 commit id', async () => {
    const asked: string[] = [];
    await planTestChanged(['--base', SHA256], async (base) => {
      asked.push(base);
      return some('test/unit/a.test.ts');
    });
    assert.deepEqual(asked, [SHA256]);
  });
});

describe("planTestChanged's reach (#1383)", () => {
  it('asks for the test files closest to the change, not the whole chain', async () => {
    const asked: string[] = [];
    await planTestChanged(['--base', SHA1], async (_base, reach) => {
      asked.push(reach);
      return { kind: 'some', files: [] };
    });
    assert.deepEqual(asked, ['direct']);
  });
});

describe('planTestChanged for a change that reaches every test file', () => {
  it('runs every test file, as npm test does', async () => {
    const args = await argsFor(everything);
    assert.equal(args.at(-1), TEST_GLOB);
    // TEST_GLOB itself ends with .test.ts: no single file is listed beside it.
    assert.deepEqual(
      args.filter((arg) => arg.endsWith('.test.ts') && arg !== TEST_GLOB),
      [],
    );
  });

  it('runs them with the options of a run of some files', async () => {
    const files = ['test/unit/a.test.ts', 'test/unit/b.test.ts'];
    const someArgs = await argsFor(some(...files));
    const allArgs = await argsFor(everything);
    assert.deepEqual(allArgs.slice(0, -1), someArgs.slice(0, -files.length));
  });
});

describe('planTestChanged for a change whose files pass the command-line limit (#1856)', () => {
  it('runs every test file instead, with the options of a run of some files', async () => {
    const args = await argsFor(some(...manyFiles(1000)));
    assert.deepEqual(args, await argsFor(everything));
    assert.ok(args.join(' ').length < 32_767);
  });

  it('says why every test file runs', async () => {
    const plan = await planFor(some(...manyFiles(1000)));
    assert.equal(
      plan.says,
      'Every test file runs: the 1000 test files the change reaches make a command line longer than 30000 characters.\n',
    );
  });

  it('still runs the files the change reaches when their command line fits', async () => {
    const files = manyFiles(300);
    assert.deepEqual((await argsFor(some(...files))).slice(-files.length), files);
  });

  it("counts node's options in the limit, not only the files (review of #1857)", async () => {
    // The Brewery test line's options, as the tests above pin them.
    const options = [
      ...TEST_COMMAND,
      '--experimental-test-coverage',
      '--test-reporter=tap',
      '--test-reporter-destination=.foedrum/tmp/test-report.tap',
      '--test-reporter=lcov',
      '--test-reporter-destination=.foedrum/tmp/coverage.lcov',
    ];
    const fileOf = (length: number): string => `test/unit/${'a'.repeat(length - 18)}.test.ts`;
    const longest = 30_000 - options.join(' ').length - 1;
    assert.equal((await argsFor(some(fileOf(longest)))).at(-1), fileOf(longest));
    assert.equal((await argsFor(some(fileOf(longest + 1)))).at(-1), TEST_GLOB);
  });
});

describe('planTestChanged says why every test file runs (#1856)', () => {
  it('names the reason the change reaches them all', async () => {
    assert.equal((await planFor(everything)).says, 'Every test file runs: package.json changed.\n');
  });

  it('says nothing more for a run of the files the change reaches', async () => {
    assert.equal((await planFor(some('test/unit/a.test.ts'))).says, '');
  });
});

describe('runPlannedTests (review of #1857)', () => {
  // What happens, in order, when a plan runs: each write, the slot taken and given back, the run.
  const runRecorded = async (
    says: string,
    run: (args: string[]) => Promise<number>,
  ): Promise<{ events: string[]; exitCode: number | Error }> => {
    const events: string[] = [];
    const exitCode = await runPlannedTests({
      plan: { kind: 'run', args: ['--test', 'test/unit/a.test.ts'], says },
      write: (text) => events.push(`write ${text}`),
      gate: async () => {
        events.push('slot taken');
        return () => events.push('slot given back');
      },
      run: async (args) => {
        events.push(`run ${args.join(' ')}`);
        return run(args);
      },
    }).catch((error: Error) => error);
    return { events, exitCode };
  };

  it('says why every test file runs before it takes a slot and runs node', async () => {
    const { events, exitCode } = await runRecorded(
      'Every test file runs: package.json changed.\n',
      async () => 0,
    );
    assert.deepEqual(events, [
      'write Every test file runs: package.json changed.\n',
      'slot taken',
      'run --test test/unit/a.test.ts',
      'slot given back',
    ]);
    assert.equal(exitCode, 0);
  });

  it("resolves to the run's exit code", async () => {
    assert.equal((await runRecorded('', async () => 3)).exitCode, 3);
  });

  it('gives the slot back when the run throws', async () => {
    const { events, exitCode } = await runRecorded('', async () => {
      throw new Error('spawn failed');
    });
    assert.equal(events.at(-1), 'slot given back');
    assert.equal(exitCode instanceof Error ? exitCode.message : exitCode, 'spawn failed');
  });
});

describe('planTestChanged for a change that reaches no test file', () => {
  it('runs no tests, and writes an empty passing TAP report and an empty LCOV', async () => {
    const plan = await planFor(some());
    assert.ok(plan.kind === 'empty', `expected no run, got ${plan.kind}`);
    assert.equal(plan.lcov, '');
    assert.match(plan.tap, /^TAP version 13\r?\n/);
    assert.match(plan.tap, /^1\.\.0$/m);
    assert.doesNotMatch(plan.tap, /^not ok/m);
  });

  it("writes a TAP report green's reader reads, as a run of no tests (#1344)", async () => {
    const plan = await planFor(some());
    assert.ok(plan.kind === 'empty', `expected no run, got ${plan.kind}`);
    const read = parseTap(plan.tap);
    assert.equal(read.readable, true, read.readable ? '' : read.reason);
    assert.deepEqual(read.readable ? read.report.tests : undefined, []);
  });

  it("writes an LCOV green's reader reads, as a report that lists no file (#1344)", async () => {
    const plan = await planFor(some());
    assert.ok(plan.kind === 'empty', `expected no run, got ${plan.kind}`);
    const read = parseLcov(plan.lcov, ROOT);
    assert.equal(read.readable, true, read.readable ? '' : read.reason);
    assert.deepEqual(read.readable ? [...read.report.keys()] : undefined, []);
  });

  it('says that no test file was reached', async () => {
    const plan = await planFor(some());
    assert.ok(plan.kind === 'empty', `expected no run, got ${plan.kind}`);
    assert.match(plan.says, /no test file/i);
  });
});

describe('planTestChanged arguments for node', () => {
  it('start with the options of the Brewery test line', async () => {
    const args = await argsFor(some('test/unit/a.test.ts'));
    assert.deepEqual(args.slice(0, TEST_COMMAND.length), TEST_COMMAND);
  });

  it('run through the checkout tmp wrapper, the cpu time preload and the five minute timeout', async () => {
    const args = await argsFor(some('test/unit/a.test.ts'));
    assert.equal(args[0], 'scripts/with-checkout-tmp.ts');
    assert.ok(args.join(' ').includes('--import ./scripts/test-cpu-time.ts --test '));
    assert.ok(args.includes('--test-timeout=300000'));
  });

  it('write a TAP report to .foedrum/tmp/test-report.tap', async () => {
    const reporters = reportersOf(await argsFor(some('test/unit/a.test.ts')));
    assert.equal(reporters.get('tap'), '.foedrum/tmp/test-report.tap');
  });

  it('write LCOV to .foedrum/tmp/coverage.lcov, and not to lcov.info', async () => {
    const args = await argsFor(some('test/unit/a.test.ts'));
    const reporters = reportersOf(args);
    assert.equal(reporters.get('lcov'), '.foedrum/tmp/coverage.lcov');
    assert.ok(args.includes('--experimental-test-coverage'));
    assert.equal([...reporters.values()].includes('lcov.info'), false);
  });

  it('set no coverage threshold', async () => {
    const args = await argsFor(some('test/unit/a.test.ts'));
    assert.ok(args.includes('--experimental-test-coverage'));
    assert.deepEqual(
      args.filter((arg) => arg.startsWith('--test-coverage-')),
      [],
    );
  });
});

// An LCOV record as node writes it: an absolute path under the checkout, `DA` per executable line
// as [line, hits], and `BRDA` per branch as [line, taken].
const ROOT = '/work/repo';
const record = (
  file: string,
  lines: [number, number][],
  branches: [number, number][] = [],
): string =>
  [
    `SF:${ROOT}/${file}`,
    ...lines.map(([line, hits]) => `DA:${line},${hits}`),
    ...branches.map(([line, taken], index) => `BRDA:${line},0,${index},${taken}`),
    'end_of_record',
    '',
  ].join('\n');

// `git diff --unified=0` of files that gained lines: each hunk adds the lines `count` from `from`.
const gained = (...files: { path: string; hunks: [from: number, count: number][] }[]): string =>
  files
    .map(({ path, hunks }) =>
      [
        `diff --git a/${path} b/${path}`,
        'index 1111111..2222222 100644',
        `--- a/${path}`,
        `+++ b/${path}`,
        ...hunks.flatMap(([from, count]) => [
          `@@ -${from - 1},0 +${from},${count} @@`,
          ...Array.from({ length: count }, (_, index) => `+line ${from + index}`),
        ]),
        '',
      ].join('\n'),
    )
    .join('');

const untested = (lcov: string, diff: string): string =>
  untestedChangedLines({ lcov, diff, root: ROOT });

describe('untestedChangedLines prints the changed lines no test ran (#1396)', () => {
  it('prints a line the change added that has no hits, by its file and line', () => {
    const lcov = record('src/a.ts', [
      [1, 1],
      [2, 1],
      [3, 0],
    ]);
    assert.equal(
      untested(lcov, gained({ path: 'src/a.ts', hunks: [[2, 2]] })),
      '1 changed line no test runs, all in src/a.ts: line 3\n',
    );
  });

  it('prints nothing when every line the change added ran', () => {
    const lcov = record('src/a.ts', [
      [1, 0],
      [2, 3],
      [3, 1],
    ]);
    assert.equal(untested(lcov, gained({ path: 'src/a.ts', hunks: [[2, 2]] })), '');
  });

  it('joins lines in a row into a range, and names each file once, in the order of the change', () => {
    const lcov = [
      record('src/b.ts', [[5, 0]]),
      record('src/a.ts', [
        [2, 0],
        [3, 0],
        [4, 0],
        [9, 1],
      ]),
    ].join('');
    assert.equal(
      untested(
        lcov,
        gained(
          { path: 'src/a.ts', hunks: [[2, 2]] },
          { path: 'src/b.ts', hunks: [[5, 1]] },
          { path: 'src/c.ts', hunks: [[1, 1]] },
        ),
      ),
      '3 changed lines no test runs: src/a.ts: lines 2–3; src/b.ts: line 5\n',
    );
  });

  it('prints a line the change added that ran, but with a branch no test took, as a branch', () => {
    const lcov = record(
      'src/a.ts',
      [[3, 4]],
      [
        [3, 1],
        [3, 0],
      ],
    );
    assert.equal(
      untested(lcov, gained({ path: 'src/a.ts', hunks: [[3, 1]] })),
      '1 changed line no test runs, all in src/a.ts: line 3 (branch not taken)\n',
    );
  });

  it('prints nothing for a line the change added whose every branch a test took', () => {
    const lcov = record(
      'src/a.ts',
      [[3, 4]],
      [
        [3, 2],
        [3, 1],
      ],
    );
    assert.equal(untested(lcov, gained({ path: 'src/a.ts', hunks: [[3, 1]] })), '');
  });

  it('prints only the lines the change added, not the file’s other lines no test ran', () => {
    const lcov = record('src/a.ts', [
      [2, 0],
      [7, 0],
      [8, 0],
    ]);
    assert.equal(
      untested(lcov, gained({ path: 'src/a.ts', hunks: [[7, 1]] })),
      '1 changed line no test runs, all in src/a.ts: line 7\n',
    );
  });

  it('reads each hunk of a file', () => {
    const lcov = record('src/a.ts', [
      [2, 0],
      [3, 1],
      [10, 0],
    ]);
    assert.equal(
      untested(
        lcov,
        gained({
          path: 'src/a.ts',
          hunks: [
            [2, 2],
            [10, 1],
          ],
        }),
      ),
      '2 changed lines no test runs, all in src/a.ts: lines 2, 10\n',
    );
  });

  it('leaves out a line the report does not list as executable, such as a comment', () => {
    const lcov = record('src/a.ts', [
      [1, 1],
      [4, 0],
    ]);
    assert.equal(
      untested(lcov, gained({ path: 'src/a.ts', hunks: [[2, 3]] })),
      '1 changed line no test runs, all in src/a.ts: line 4\n',
    );
  });

  it('prints nothing for a changed file the report does not list, as green judges none', () => {
    const lcov = record('src/other.ts', [[1, 0]]);
    assert.equal(untested(lcov, gained({ path: 'src/a.ts', hunks: [[1, 3]] })), '');
  });

  it('prints every line a new code file added when no test file was reached and the LCOV is empty (#1344)', () => {
    assert.equal(
      untested('', gained({ path: 'src/a.ts', hunks: [[1, 3]] })),
      '3 changed lines no test runs, all in src/a.ts: lines 1–3\n',
    );
  });

  it('prints the lines of each hunk of a file when the LCOV is empty (#1344)', () => {
    assert.equal(
      untested(
        '',
        gained({
          path: 'src/a.ts',
          hunks: [
            [2, 1],
            [8, 2],
          ],
        }),
      ),
      '3 changed lines no test runs, all in src/a.ts: lines 2, 8–9\n',
    );
  });

  it('prints nothing for a change that added no line when the LCOV is empty', () => {
    const removal = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -2,1 +1,0 @@',
      '-gone',
      '',
    ].join('\n');
    assert.equal(untested('', removal), '');
  });

  it('prints nothing for a change that added no line', () => {
    const removal = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -2,1 +1,0 @@',
      '-gone',
      '',
    ].join('\n');
    assert.equal(untested(record('src/a.ts', [[1, 0]]), removal), '');
  });
});

describe('planTestChanged --base', () => {
  const refused = async (argv: string[], reason: RegExp) => {
    let asked = false;
    await assert.rejects(
      planTestChanged(argv, async () => {
        asked = true;
        return some();
      }),
      reason,
    );
    assert.equal(asked, false, 'the change is not read for a refused base');
  };

  it('is refused when it is a branch name', async () => {
    await refused(['--base', 'main'], /--base must be a full commit id, not "main"/);
  });

  it('is refused when it is an abbreviated commit id', async () => {
    await refused(['--base', SHA1.slice(0, 7)], /--base must be a full commit id/);
  });

  it('is refused when it is a revision expression', async () => {
    await refused(['--base', `${SHA1}~1`], /--base must be a full commit id/);
  });

  it('is refused when it reads as a git option', async () => {
    await refused(['--base=--output=x'], /--base must be a full commit id/);
  });

  it('is refused when it is empty', async () => {
    await refused(['--base', ''], /--base must be a full commit id/);
  });

  it('is refused when it has capital letters, as check.ts refuses it', async () => {
    await refused(['--base', SHA1.toUpperCase()], /--base must be a full commit id/);
  });

  it('is refused when it is missing', async () => {
    await refused([], /--base/);
  });

  it('is refused with a merged base that is no full commit id (ADR 1834)', async () => {
    await refused(['--base', SHA1, '--merged', 'main'], /--merged must be a full commit id/);
  });

  it('is refused with an option it does not know', async () => {
    await refused(['--base', SHA1, '--all'], /--all/);
  });
});
