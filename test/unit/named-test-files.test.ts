// The test files the red proof's files-only run names (ADR 0512): a file whose name marks a test,
// in a module's test area, that is no kind's, grouped by module.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { namesTestFile } from '../../src/checks/gravity.ts';
import { namedTestFiles } from '../../src/checks/test-kinds.ts';
import type { EffectiveModule } from '../../src/checks/test-map.ts';

describe('namesTestFile (ADR 0512)', () => {
  it('takes test or spec between separators, and a Test or Spec suffix before the extension', () => {
    for (const path of [
      'test/a.test.mjs',
      'test/tests.py',
      'test/test_add.py',
      'pkg/add_test.go',
      'api/test/b.spec.ts',
      'src/Calc.Tests/CalculatorTests.cs',
      'src/FooTest.java',
      'src/ServiceSpec.scala',
      'test/a-tests.js',
      'pkg/a_test',
      'spec',
    ]) {
      assert.equal(namesTestFile(path), true, path);
    }
  });

  it('leaves out a data file whose name holds test or spec, which a runner reports as a load failure', () => {
    for (const path of [
      'test/fixtures/order.test.json',
      'test/fixtures/order.test.jsonc',
      'test/fixtures/openapi.spec.yaml',
      'test/fixtures/openapi.spec.yml',
      'test/fixtures/a.test.toml',
      'test/fixtures/a.test.xml',
      'test/fixtures/a.test.csv',
      'test/fixtures/a.test.txt',
      'test/fixtures/a.test.md',
      'test/a.test.ts.snap',
      'test/a.test.ts.snapshot',
      'test/fixtures/ORDER.TEST.JSON',
    ]) {
      assert.equal(namesTestFile(path), false, path);
    }
  });

  it('leaves out a fixture or a helper, though its folder or part of its name looks like a test', () => {
    for (const path of [
      'test/helpers/build.mjs',
      'test/fixtures/ServiceTest.cs.snap',
      'test/latest.js',
      'test/contest.ts',
      'test/Contest.cs',
      'test/a.testing.js',
      'test/inspect.ts',
      'tests/helper.ts',
    ]) {
      assert.equal(namesTestFile(path), false, path);
    }
  });

  it('reads the name of the file, never its folder', () => {
    assert.equal(namesTestFile('a.test.d/build.mjs'), false);
    assert.equal(namesTestFile('build/a.test.mjs'), true);
  });
});

const module = (name: string, folder: string, kinds?: EffectiveModule['module']['kinds']) =>
  ({
    module: {
      name,
      code: [`${folder}/src/**`],
      tests: { paths: [`${folder}/test/**`] },
      testReport: { format: 'tap', path: `${folder}/out.tap` },
      coverage: 'none',
      ...(kinds === undefined ? {} : { kinds }),
    },
    added: false,
  }) satisfies EffectiveModule;

describe('namedTestFiles (ADR 0512)', () => {
  const modules = [
    module('web', 'web', [
      {
        kind: 'integration',
        paths: ['web/test/integration/**'],
        coverage: { format: 'lcov', path: 'web/int.info' },
      },
    ]),
    module('api', 'api'),
  ];

  it("groups the files by the module whose test area holds them, in the diff's order", () => {
    const named = namedTestFiles(
      modules,
      ['api/test/b.test.mjs', 'web/test/a.test.mjs', 'api/test/c.spec.mjs'],
      false,
    );
    assert.deepEqual(
      [...named],
      [
        ['api', ['api/test/b.test.mjs', 'api/test/c.spec.mjs']],
        ['web', ['web/test/a.test.mjs']],
      ],
    );
  });

  it('leaves out a file of code, a helper, a file of no module, and a kind’s test file', () => {
    const named = namedTestFiles(
      modules,
      [
        'web/src/a.test.mjs',
        'web/test/helper.mjs',
        'other/a.test.mjs',
        'web/test/integration/b.test.mjs',
        'web/test/c.test.mjs',
      ],
      false,
    );
    assert.deepEqual([...named], [['web', ['web/test/c.test.mjs']]]);
  });

  it('names no file for a step that changed none a run could name', () => {
    assert.equal(namedTestFiles(modules, ['web/test/helper.mjs'], false).size, 0);
  });
});
