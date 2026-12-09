// Where the uncovered-line check applies the after-finally rule (ADR 1696), through
// createUncoveredCheck on fakes: which reports it judges, which files it reads, and the reader it
// uses by default. The rule's own cases are after-finally.test.ts's.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { moduleReports } from '../../src/checks/module-reports.ts';
import { createUncoveredCheck } from '../../src/checks/uncovered-check.ts';
import type { AttemptEnd } from '../../src/engine/brewer-runner.ts';
import type { ReadCoverage } from '../../src/formats/coverage-report.ts';
import { parseLcov } from '../../src/formats/lcov.ts';
import type { TestMap, TestMapModule } from '../../src/schemas/test-map.ts';
import { fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const base = 'a'.repeat(40);
const branch = 'foedrum/12-1/green/1';
const calc: TestMapModule = {
  name: 'calc',
  code: ['src/**'],
  tests: { paths: ['test/**'] },
  testReport: { format: 'tap', path: 'tap.txt' },
  coverage: { format: 'lcov', path: 'lcov.info' },
};

// The try returns, the catch rethrows, and the finally is line 6.
const hint = [
  'export const hint = (store: Store): string => {',
  '  try {',
  '    return store.read();',
  '  } catch (error) {',
  '    throw error;',
  '  } finally {',
  '    store.close();',
  '  }',
  '};',
].join('\n');
const FINALLY = 6;
const report = [
  'SF:src/calc.ts',
  ...Array.from({ length: 9 }, (_, index) => `DA:${index + 1},1`),
  `BRDA:${FINALLY},0,0,0`,
  'end_of_record',
].join('\n');

/** A diff that adds the first `lines` lines of each file. */
const adding = (lines: number, ...files: string[]): string =>
  files
    .flatMap((file) => [
      `diff --git a/${file} b/${file}`,
      `--- a/${file}`,
      `+++ b/${file}`,
      `@@ -0,0 +1,${lines} @@`,
      ...Array.from({ length: lines }, (_, index) => `+line ${index + 1}`),
    ])
    .concat('')
    .join('\n');

const passed: AttemptEnd = { ending: { kind: 'succeeded', output: null }, readings: [] };

/** The check on a worktree at `path`, with the `source` reader only when a test injects it. */
const check = async ({
  path,
  module = calc,
  diff,
  source,
}: {
  path: string;
  module?: TestMapModule;
  diff: string;
  source?: (path: string) => string | undefined;
}) => {
  const asked: string[] = [];
  const { git } = fakeGit((_cwd, args) =>
    args.includes('diff') ? ok(diff) : { code: 1, stdout: '', stderr: 'unexpected git' },
  );
  const map: TestMap = {
    derivedFrom: { globs: ['**/package.json'], paths: [] },
    modules: [module],
  };
  const uncovered = createUncoveredCheck({
    git,
    clone: () => join(path, 'clone.git'),
    platform: 'linux',
    testReportsOf: moduleReports({
      reports: {
        clear: () => assert.fail('no test report is cleared'),
        read: () => ({ kind: 'missing' }),
      },
      find: (pattern) => ({ paths: [join(path, pattern)] }),
      isFolder: () => false,
    }),
    testMap: {
      at: async () => ({ kind: 'none' }),
      reports: (pattern) => ({ paths: [join(path, pattern)] }),
      coverage: (): ReadCoverage => parseLcov(report, path),
      ...(source === undefined
        ? {}
        : {
            source: (file: string) => {
              asked.push(file);
              return source(file);
            },
          }),
      isFolder: () => false,
    },
  });
  const end = await uncovered(
    passed,
    { repo: 'acme/api', path, branch, commit: 'c'.repeat(40) },
    { base, before: { kind: 'map', map }, after: map },
    new AbortController().signal,
  );
  return { end, asked };
};

describe('createUncoveredCheck: where the after-finally rule applies (ADR 1696)', () => {
  let dir: TempDir;
  before(() => {
    dir = makeTempDir('uncovered-after-finally');
    mkdirSync(join(dir.path, 'src'));
    writeFileSync(join(dir.path, 'src', 'calc.ts'), hint);
  });
  after(() => dir.remove());

  it('reads the file at the tip with the default reader, so a finally of such a try passes', async () => {
    const { end } = await check({ path: dir.path, diff: adding(9, 'src/calc.ts') });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });

  it('leaves a Cobertura report as it is, whose branch counts are not V8', async () => {
    const dotnet: TestMapModule = { ...calc, coverage: { format: 'cobertura', path: 'cobertura' } };
    const { end } = await check({
      path: dir.path,
      module: dotnet,
      diff: adding(9, 'src/calc.ts'),
      source: () => hint,
    });
    assert.equal(
      end.ending.kind === 'failed' && end.ending.reason,
      `1 changed line no test runs, all in src/calc.ts: line ${FINALLY} (branch not taken)`,
    );
  });

  it('reads only the changed files of a code area', async () => {
    const { asked } = await check({
      path: dir.path,
      diff: adding(9, 'src/calc.ts', 'docs/notes.md'),
      source: () => hint,
    });
    assert.deepEqual(asked, ['src/calc.ts']);
  });
});
