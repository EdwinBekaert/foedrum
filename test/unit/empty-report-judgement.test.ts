// What an empty report of a run no test reached judges (#1344, ADR 0542): green's judgeCoverage and
// the printout of scripts/test-changed name the lines a change added in code, and only an LCOV is
// read so.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { untestedChangedLines } from '../../scripts/test-changed/core.ts';
import type { EffectiveModule } from '../../src/checks/test-map.ts';
import { judgeCoverage } from '../../src/checks/uncovered.ts';
import type { CoverageReport } from '../../src/formats/coverage-report.ts';
import type { TestMapModule } from '../../src/schemas/test-map.ts';

const moduleOf = (coverage: TestMapModule['coverage']): EffectiveModule => ({
  added: false,
  module: {
    name: 'calc',
    code: ['src/**'],
    tests: { paths: ['test/**'] },
    testReport: { format: 'tap', path: 'tap.txt' },
    coverage,
  },
});

const none: CoverageReport = new Map();
const changed = [{ path: 'src/calc.ts', addedAt: [2, 3] }];

describe('judgeCoverage of a report that lists no file', () => {
  it('counts every line the change added in code as one no test runs, for an LCOV', () => {
    const verdict = judgeCoverage({
      modules: [moduleOf({ format: 'lcov', path: 'lcov.info' })],
      changed,
      report: none,
      foldCase: false,
    });
    assert.deepEqual(verdict.uncovered, [
      { file: 'src/calc.ts', line: 2, branch: false },
      { file: 'src/calc.ts', line: 3, branch: false },
    ]);
    assert.deepEqual(verdict.notLoaded, []);
  });

  it('keeps a file a Cobertura report does not list as one with no executable line', () => {
    const verdict = judgeCoverage({
      modules: [moduleOf({ format: 'cobertura', path: 'TestResults' })],
      changed,
      report: none,
      foldCase: false,
    });
    assert.deepEqual(verdict.uncovered, []);
    assert.deepEqual(verdict.noLines, ['src/calc.ts']);
  });

  it('keeps a file an LCOV that lists others does not list as one no test loaded', () => {
    const others: CoverageReport = new Map([['src/other.ts', new Map([[1, { hits: 1 }]])]]);
    const verdict = judgeCoverage({
      modules: [moduleOf({ format: 'lcov', path: 'lcov.info' })],
      changed,
      report: others,
      foldCase: false,
    });
    assert.deepEqual(verdict.uncovered, []);
    assert.deepEqual(verdict.notLoaded, ['src/calc.ts']);
  });
});

describe('untestedChangedLines of an empty LCOV names only the code files of the change', () => {
  const diffOf = (path: string): string =>
    [
      `diff --git a/${path} b/${path}`,
      `--- a/${path}`,
      `+++ b/${path}`,
      '@@ -0,0 +1,2 @@',
      '+one',
      '+two',
      '',
    ].join('\n');

  it('names the lines of a code file', () => {
    assert.equal(
      untestedChangedLines({ lcov: '', diff: diffOf('src/a.ts'), root: '/work/repo' }),
      '2 changed lines no test runs, all in src/a.ts: lines 1–2\n',
    );
  });

  it('names none of a docs file', () => {
    assert.equal(
      untestedChangedLines({ lcov: '', diff: diffOf('docs/a.md'), root: '/work/repo' }),
      '',
    );
  });
});
