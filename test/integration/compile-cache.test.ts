// The preloads of npm test and npm run test:integration run each test process with Node's compile
// cache in the checkout's .foedrum/compile-cache, except a process that collects coverage, whose
// report a warm cache would change (ADR 0521).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { makeTempDir } from '../helpers/temp-dir.ts';

const root = join(import.meta.dirname, '..', '..');
const fixtures = 'test/fixtures/compile-cache';
const CACHE = join(root, '.foedrum', 'compile-cache');

// node --test on one fixture with the given --import module and node options, killed after 60 s.
const run = (fixture: string, preload: string, options: string[], env: NodeJS.ProcessEnv = {}) => {
  const result = spawnSync(
    process.execPath,
    ['--import', preload, '--test', ...options, `${fixtures}/${fixture}`],
    // Without NODE_TEST_CONTEXT, which would make the child skip its files as a nested run, and
    // without the coverage and cache settings of the run that started this file.
    {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_TEST_CONTEXT: undefined,
        NODE_V8_COVERAGE: undefined,
        NODE_COMPILE_CACHE: undefined,
        NODE_DISABLE_COMPILE_CACHE: undefined,
        ...env,
      },
      timeout: 60_000,
    },
  );
  assert.equal(result.error, undefined, `${fixture}: ${result.error?.message}`);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout;
};

// The folder the fixture printed; node keeps the cache in a folder per node version in it.
const cacheOf = (output: string): string | undefined => {
  const printed = /compile cache: (.*)/.exec(output)?.[1]?.trim();
  return printed === undefined || printed === 'off' ? printed : dirname(printed);
};

describe('the compile cache of the test processes', () => {
  for (const preload of ['./scripts/test-cpu-time.ts', './scripts/lower-priority.ts']) {
    it(`${preload} runs a test process with the cache in .foedrum/compile-cache`, () => {
      const output = run('cache-dir.test.ts', preload, ['--test-reporter=spec']);
      assert.equal(cacheOf(output), CACHE, output);
    });
  }

  it('leaves the cache off in a test process that collects coverage', () => {
    const output = run('cache-dir.test.ts', './scripts/test-cpu-time.ts', [
      '--experimental-test-coverage',
      '--test-reporter=spec',
    ]);
    assert.equal(cacheOf(output), 'off', output);
  });

  describe('coverage', () => {
    const dir = makeTempDir('compile-cache');
    after(() => dir.remove());

    // The fixture's LCOV through npm test's preload, in `name`.lcov.
    const lcov = (name: string, env: NodeJS.ProcessEnv = {}): string => {
      const file = join(dir.path, `${name}.lcov`);
      run(
        'branches.test.ts',
        './scripts/test-cpu-time.ts',
        [
          '--experimental-test-coverage',
          // node leaves files under test/ out of its coverage by default; the defaults go when an
          // exclude is given.
          '--test-coverage-include=**/compile-cache/branches.ts',
          '--test-coverage-exclude=**/*.test.ts',
          '--test-reporter=lcov',
          `--test-reporter-destination=${file}`,
        ],
        env,
      );
      return readFileSync(file, 'utf8');
    };

    it('reports the same lines, branches and functions after a run that filled the cache', () => {
      // A run without coverage compiles the fixture into the cache first.
      const filling = run('branches.test.ts', './scripts/test-cpu-time.ts', [
        '--test-reporter=spec',
      ]);
      assert.equal(cacheOf(filling), CACHE, filling);
      const uncached = lcov('uncached', { NODE_DISABLE_COMPILE_CACHE: '1' });
      assert.match(uncached, /^SF:.*branches\.ts$/m);
      assert.match(uncached, /^BRDA:/m);
      assert.equal(lcov('after-cache'), uncached);
    });
  });
});
