// The planning of the test kinds of a check step and a red proof (#1175, ADR 0430): which kinds a
// batch's changed files belong to, and the line that runs each of them, as the core reads them.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { kindCoveragePath } from '../../src/checks/module-reports.ts';
import { planKinds } from '../../src/checks/test-kinds.ts';
import { type EffectiveModule, kindFiles } from '../../src/checks/test-map.ts';
import type { TestKind } from '../../src/schemas/test-map.ts';

const integration: TestKind = {
  kind: 'integration',
  paths: ['test/integration/**/*.test.ts'],
  coverage: { format: 'lcov', path: 'it.lcov' },
};
const e2e: TestKind = {
  kind: 'e2e',
  paths: ['web/e2e/**/*.test.ts'],
  coverage: { format: 'cobertura', path: 'e2e-coverage' },
};

const moduleOf = (name: string, kinds?: TestKind[]): EffectiveModule => ({
  added: false,
  module: {
    name,
    code: [`${name}/src/**`],
    tests: { paths: [`${name}/test/**`] },
    testReport: { format: 'tap', path: `${name}.tap` },
    coverage: 'none',
    ...(kinds === undefined ? {} : { kinds }),
  },
});

const api = moduleOf('api', [integration]);
const web = moduleOf('web', [e2e]);
const plain = moduleOf('plain');

describe('kindFiles: the changed files of each kind a map lists (ADR 0430)', () => {
  it('gives each kind of every module the files its globs match, none for a kind no file belongs to', () => {
    const files = kindFiles(
      [api, plain, web],
      ['web/e2e/login.test.ts', 'test/integration/a/b.test.ts', 'src/x.ts'],
      false,
    );
    assert.deepEqual(files, [
      {
        kind: 'integration',
        coverage: integration.coverage,
        files: ['test/integration/a/b.test.ts'],
      },
      { kind: 'e2e', coverage: e2e.coverage, files: ['web/e2e/login.test.ts'] },
    ]);
    assert.deepEqual(
      kindFiles([api, web], ['web/e2e/login.test.ts'], false).map(({ kind, files }) => [
        kind,
        files,
      ]),
      [
        ['integration', []],
        ['e2e', ['web/e2e/login.test.ts']],
      ],
    );
  });

  it('matches a path in any case only where the file system folds case', () => {
    const path = 'Test/Integration/A.test.ts';
    assert.deepEqual(kindFiles([api], [path], true)[0]?.files, [path]);
    assert.deepEqual(kindFiles([api], [path], false)[0]?.files, []);
  });

  it('lists nothing for modules that list no kinds', () => {
    assert.deepEqual(kindFiles([plain], ['test/integration/a.test.ts'], false), []);
  });
});

describe('kindCoveragePath: where the kinds of a module write their coverage (ADR 0430)', () => {
  it('gives the coverage path of each kind, none for a module without kinds', () => {
    assert.deepEqual(kindCoveragePath({ ...api.module, kinds: [integration, e2e] }), [
      'it.lcov',
      'e2e-coverage',
    ]);
    assert.deepEqual(kindCoveragePath(plain.module), []);
  });
});

describe('planKinds: the runs of the kinds a change added test files of (ADR 0430)', () => {
  const commands = {
    integration: 'node --test {files}',
    e2e: { run: 'playwright test {files}', windows: 'playwright.cmd test {files}' },
  };
  const changed = [
    'test/integration/a.test.ts',
    'web/e2e/login.test.ts',
    'test/integration/b.test.ts',
  ];

  it("plans the line of each kind with files, the platform's line, with its files in the order given", () => {
    const linux = planKinds([api, web], commands, 'linux', changed, false);
    assert.deepEqual('runs' in linux ? linux.runs.map(({ check }) => check.command) : linux, [
      'node --test test/integration/a.test.ts test/integration/b.test.ts',
      'playwright test web/e2e/login.test.ts',
    ]);
    const windows = planKinds([api, web], commands, 'win32', changed, false);
    assert.deepEqual('runs' in windows ? windows.runs.map(({ check }) => check.command) : windows, [
      'node --test test/integration/a.test.ts test/integration/b.test.ts',
      'playwright.cmd test web/e2e/login.test.ts',
    ]);
  });

  it("keeps each run's coverage, and plans no run for a kind no changed file belongs to", () => {
    const only = planKinds([api, web], commands, 'linux', ['web/e2e/login.test.ts'], false);
    assert.deepEqual('runs' in only ? only.runs.map(({ coverage }) => coverage) : only, [
      e2e.coverage,
    ]);
    assert.deepEqual(planKinds([api, web], commands, 'linux', ['src/x.ts'], false), { runs: [] });
  });

  it('blocks on a kind the map lists that has no command, and on a command no kind lists', () => {
    assert.deepEqual(
      planKinds([api, web], { integration: commands.integration }, 'linux', [], false),
      {
        blocked:
          'the test map lists the test kind "e2e", and checks.kinds of foedrum.jsonc gives it no command (ADR 0430)',
      },
    );
    assert.deepEqual(planKinds([api], commands, 'linux', [], false), {
      blocked:
        'checks.kinds of foedrum.jsonc gives a command to the test kind "e2e", which no module of the test map lists (ADR 0430)',
    });
  });

  it('plans one run for a kind name two modules list, with the changed files of both', () => {
    const shared = (name: string): EffectiveModule =>
      moduleOf(name, [{ ...integration, paths: [`${name}/test/integration/**/*.test.ts`] }]);
    const planned = planKinds(
      [shared('api'), shared('web')],
      { integration: commands.integration },
      'linux',
      ['web/test/integration/b.test.ts', 'api/test/integration/a.test.ts', 'api/src/a.ts'],
      false,
    );
    assert.deepEqual('runs' in planned ? planned.runs.map(({ check }) => check.command) : planned, [
      'node --test api/test/integration/a.test.ts web/test/integration/b.test.ts',
    ]);
  });

  it('blocks on a kind name two modules list with different coverage, the path or the format', () => {
    const listing = (name: string, coverage: TestKind['coverage']): EffectiveModule =>
      moduleOf(name, [
        { ...integration, paths: [`${name}/test/integration/**/*.test.ts`], coverage },
      ]);
    const plan = (second: TestKind['coverage']) =>
      planKinds(
        [listing('api', { format: 'lcov', path: 'a.lcov' }), listing('web', second)],
        { integration: commands.integration },
        'linux',
        ['web/test/integration/x.test.ts'],
        false,
      );
    const expected = {
      blocked:
        'the test map lists the test kind "integration" with two coverage entries, and its one command writes one report (ADR 0430)',
    };
    assert.deepEqual(plan({ format: 'lcov', path: 'b.lcov' }), expected);
    assert.deepEqual(plan({ format: 'cobertura', path: 'a.lcov' }), expected);
    const same = plan({ format: 'lcov', path: 'a.lcov' });
    assert.ok('runs' in same, JSON.stringify(same));
  });

  it('plans nothing for a map without kinds and a repository without commands', () => {
    assert.deepEqual(planKinds([plain], undefined, 'linux', ['a.test.ts'], false), { runs: [] });
  });

  it('fails on a test file a command line cannot carry as one word', () => {
    const odd = planKinds([api, web], commands, 'linux', ['test/integration/a b.test.ts'], false);
    assert.ok(
      'failed' in odd && odd.failed.includes('cannot be listed on one line'),
      JSON.stringify(odd),
    );
  });
});
