// What scripts/test-changed.ts runs: the test files the change since --base reaches, as npm run
// check picks them, with a TAP report and LCOV in .foedrum/tmp and no coverage thresholds.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Affected } from '../../scripts/affected-tests/core.ts';
import { TEST_COMMAND, TEST_GLOB } from '../../scripts/check.ts';
import { planTestChanged } from '../../scripts/test-changed/core.ts';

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

describe('planTestChanged for a change that reaches no test file', () => {
  it('runs no tests, and writes an empty passing TAP report and an empty LCOV', async () => {
    const plan = await planFor(some());
    assert.ok(plan.kind === 'empty', `expected no run, got ${plan.kind}`);
    assert.equal(plan.lcov, '');
    assert.match(plan.tap, /^TAP version 13\r?\n/);
    assert.match(plan.tap, /^1\.\.0$/m);
    assert.doesNotMatch(plan.tap, /^not ok/m);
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

  it('is refused with an option it does not know', async () => {
    await refused(['--base', SHA1, '--all'], /--all/);
  });
});
