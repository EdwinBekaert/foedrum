// A round that merges the base midway and moves an older test out of a file the merge brought in:
// the test is no older for the name of its new file. Through createMappedProof on fakes; no process
// starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deletion } from '../helpers/deletion-patch.ts';
import { proveSurvivorRound } from '../helpers/later-round-proof.ts';
import {
  appended,
  fileText,
  junitMap,
  junitTests,
  newFile,
  testcase,
  testsuite,
} from '../helpers/later-round-reports.ts';

const zero = ['def test_zero():', '    assert add(0, 0) == 0'];
const far = ['def test_far():', '    assert add(0, 2) == 2'];
const addFile = 'tests/test_add.py';
const farFile = 'tests/test_remote.py';
const movedFile = 'tests/test_distance.py';
const commented = appended(addFile, zero, ['# zero']);
const noNewTest = {
  kind: 'failed',
  retryable: false,
  reason: 'the red proof of step gauge failed: no test fails, so none shows the behaviour missing',
};

describe('a round with testFiles that moves an older test out of a file its midway merge brought', () => {
  it('takes the moved test for no added one in a report with no line numbers', async () => {
    const end = await proveSurvivorRound({
      from: 'implement',
      first: newFile(addFile, zero),
      merge: { before: commented.round, brought: newFile(farFile, far) },
      round: deletion(farFile, far) + newFile(movedFile, far),
      files: {
        [addFile]: { before: fileText(zero), merged: commented.after, after: commented.after },
        [farFile]: { merged: fileText(far), base: fileText(far), after: '' },
        [movedFile]: { after: fileText(far) },
      },
      listed: ['src/add.mjs', addFile, farFile, movedFile],
      atBase: ['src/add.mjs'],
      testFiles: 'pytest {files}',
      map: junitMap({ name: 'api', tests: ['tests/**'] }),
      onCode: junitTests(
        testsuite(
          'pytest',
          testcase({ classname: 'tests.test_add', name: 'test_zero' }),
          testcase({ classname: 'tests.test_distance', name: 'test_far' }),
        ),
      ),
    });
    assert.notEqual(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
    assert.deepEqual(end.ending, noNewTest);
  });
});

describe('a round with testFiles whose new file inherits a test its midway merge added to a shared class', () => {
  const more = ['class BaseCases:', '    def test_more(self):', '        assert add(1, 1) == 2'];
  const newTestFile = 'tests/test_new.py';

  /** The proof of a round that writes no test of its own: `test_new.py` only imports `from`. */
  const prove = (base: string, from: string, between: Record<string, string> = {}) => {
    const written = [`from ${from} import BaseCases`, 'class TestNew(BaseCases):', '    pass'];
    const held = Object.entries(between);
    return proveSurvivorRound({
      from: 'implement',
      first: newFile(addFile, zero),
      merge: { before: commented.round, brought: newFile(base, more) },
      round: newFile(newTestFile, written),
      files: {
        [addFile]: { before: fileText(zero), merged: commented.after, after: commented.after },
        [base]: { merged: fileText(more), base: fileText(more), after: fileText(more) },
        [newTestFile]: { after: fileText(written) },
        ...Object.fromEntries(
          held.map(([path, text]) => [
            path,
            { before: text, merged: text, base: text, after: text },
          ]),
        ),
      },
      listed: ['src/add.mjs', addFile, base, newTestFile, ...held.map(([path]) => path)],
      atBase: ['src/add.mjs'],
      testFiles: 'pytest {files}',
      map: junitMap({ name: 'api', tests: ['tests/**'] }),
      onCode: junitTests(
        testsuite(
          'pytest',
          testcase({ classname: 'tests.test_add', name: 'test_zero' }),
          testcase({ classname: 'tests.test_new.TestNew', name: 'test_more' }),
        ),
      ),
    });
  };

  for (const [name, base, from, between] of [
    ['a conftest.py', 'tests/conftest.py', 'conftest', {}],
    ['a file no name marks as a test', 'tests/base_cases.py', 'tests.base_cases', {}],
    ['a test file the new one imports', 'tests/test_base.py', 'tests.test_base', {}],
    [
      'a test file a shared file imports',
      'tests/test_base.py',
      'tests.shared',
      { 'tests/shared.py': 'from tests.test_base import BaseCases\n' },
    ],
    [
      'a test file another test file imports',
      'tests/test_base.py',
      'tests.test_mid',
      { 'tests/test_mid.py': 'from tests.test_base import BaseCases\n' },
    ],
    [
      'a test file the package imports',
      'tests/test_base.py',
      'tests',
      { 'tests/__init__.py': 'from .test_base import BaseCases\n' },
    ],
  ] as const) {
    it(`takes the inherited test for no added one, the class in ${name}`, async () => {
      const end = await prove(base, from, between);
      assert.deepEqual(end.ending, noNewTest);
    });
  }

  it('takes the inherited test for no added one, the class in a language no list of code files names', async () => {
    const base = 'tests/BaseTest.cfc';
    const newTest = 'tests/NewTest.cfc';
    const shared = [
      'component extends="testbox.system.BaseSpec" {',
      '  function run() {',
      '    it("adds one and one", function() { expect(add(1, 1)).toBe(2); });',
      '  }',
      '}',
    ];
    const written = ['component extends="BaseTest" {', '}'];
    const end = await proveSurvivorRound({
      from: 'implement',
      first: newFile(addFile, zero),
      merge: { before: commented.round, brought: newFile(base, shared) },
      round: newFile(newTest, written),
      files: {
        [addFile]: { before: fileText(zero), merged: commented.after, after: commented.after },
        [base]: { merged: fileText(shared), base: fileText(shared), after: fileText(shared) },
        [newTest]: { after: fileText(written) },
      },
      listed: ['src/add.mjs', addFile, base, newTest],
      atBase: ['src/add.mjs'],
      testFiles: 'testbox {files}',
      map: junitMap({ name: 'api', tests: ['tests/**'] }),
      onCode: junitTests(
        testsuite(
          'testbox',
          testcase({ classname: 'tests.test_add', name: 'test_zero' }),
          testcase({ classname: 'tests.NewTest', name: 'adds one and one' }),
        ),
      ),
    });
    assert.deepEqual(end.ending, noNewTest);
  });

  it('takes the inherited test for no added one, declared as a function of a .cfc', async () => {
    const base = 'tests/BaseTest.cfc';
    const newTest = 'tests/NewTest.cfc';
    const shared = [
      'component extends="testbox.system.BaseSpec" {',
      '  function testMore() {',
      '    expect(add(1, 1)).toBe(2);',
      '  }',
      '}',
    ];
    const written = ['component extends="BaseTest" {', '}'];
    const end = await proveSurvivorRound({
      from: 'implement',
      first: newFile(addFile, zero),
      merge: { before: commented.round, brought: newFile(base, shared) },
      round: newFile(newTest, written),
      files: {
        [addFile]: { before: fileText(zero), merged: commented.after, after: commented.after },
        [base]: { merged: fileText(shared), base: fileText(shared), after: fileText(shared) },
        [newTest]: { after: fileText(written) },
      },
      listed: ['src/add.mjs', addFile, base, newTest],
      atBase: ['src/add.mjs'],
      testFiles: 'testbox {files}',
      map: junitMap({ name: 'api', tests: ['tests/**'] }),
      onCode: junitTests(
        testsuite(
          'testbox',
          testcase({ classname: 'tests.test_add', name: 'test_zero' }),
          testcase({ classname: 'tests.NewTest', name: 'testMore' }),
        ),
      ),
    });
    assert.deepEqual(end.ending, noNewTest);
  });

  it('blocks on the environment when a file the run can load cannot be read', async () => {
    const end = await proveSurvivorRound({
      from: 'implement',
      first: newFile(addFile, zero),
      merge: { before: commented.round, brought: newFile(farFile, far) },
      round: commented.round,
      files: {
        [addFile]: { before: fileText(zero), merged: commented.after, after: commented.after },
        [farFile]: { merged: fileText(far), base: fileText(far), after: fileText(far) },
        // Listed, and held by no commit.
        'tests/shared.py': {} as { after: string },
      },
      listed: ['src/add.mjs', addFile, farFile, 'tests/shared.py'],
      atBase: ['src/add.mjs'],
      testFiles: 'pytest {files}',
      map: junitMap({ name: 'api', tests: ['tests/**'] }),
      onCode: junitTests(
        testsuite('pytest', testcase({ classname: 'tests.test_add', name: 'test_zero' })),
      ),
    });
    assert.match(JSON.stringify(end.ending), /tests\/shared\.py at b{40} cannot be read/);
  });
});
