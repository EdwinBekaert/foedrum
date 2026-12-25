// Which tests of a survivor round are older ones where the Gauger's cases do not reach: a test in a
// file the round never changed, a file the round added, a display name and two tests claiming one
// declaration. Pure, and createMappedProof on fakes; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { lineOutsideTests, testsAddedBy } from '../../src/checks/red-proof.ts';
import { unplacedReport } from '../helpers/added-tests.ts';
import { proveSurvivorRound, ran, strengthened, testFile } from '../helpers/later-round-proof.ts';
import {
  fileText,
  junitMap,
  junitTests,
  newFile,
  noKill,
  tapTests,
  testcase,
  testsuite,
} from '../helpers/later-round-reports.ts';

const older = ['def test_zero():', '    assert add(0, 0) == 0'];
const elsewhere = ['def test_far():', '    assert add(0, 2) == 2'];

/** pytest's JUnit of `older` and `elsewhere`, the test of `elsewhere` failing when asked. */
const pytest = (farFails: boolean) =>
  junitTests(
    testsuite(
      'pytest',
      testcase({ classname: 'tests.test_add', name: 'test_zero' }),
      testcase({
        classname: 'tests.test_far',
        name: 'test_far',
        ...(farFails ? { failure: { message: 'assert 0 == 2' } } : {}),
      }),
    ),
  );

/** The red proof of a survivor round that added the helper test file `tests/test_new.py`. */
const prove = (after: string | undefined) =>
  proveSurvivorRound({
    first: newFile('tests/test_add.py', older),
    round: newFile('tests/test_new.py', ['def test_new():', '    assert add(1, 1) == 2']),
    files: {
      'tests/test_add.py': { before: fileText(older), after: fileText(older) },
      'tests/test_far.py': { before: fileText(elsewhere), after: fileText(elsewhere) },
      // git cannot read a file with no text at the round's tip.
      'tests/test_new.py': { after: after as string },
    },
    listed: ['tests/test_add.py', 'tests/test_far.py', 'tests/test_new.py'],
    map: junitMap({ name: 'api', tests: ['tests/**'] }),
    onCode: [
      ...pytest(false),
      ...junitTests(
        testsuite('pytest', testcase({ classname: 'tests.test_new', name: 'test_new' })),
      ),
    ],
    mutated: () => ran(pytest(true)),
  });

describe('a test in a file a survivor round never changed, placed by its classname', () => {
  it('is no added one, so its kill proves no round', async () => {
    const end = await prove('def test_new():\n    assert add(1, 1) == 2\n');
    assert.deepEqual(end.ending, noKill);
  });
});

describe('an unplaced test of a file neither a survivor round nor its step changed', () => {
  const floorFile = 'test/floor.test.mjs';
  const floors = "it('floors', () => {\n  assert.equal(floor(1.5), 1);\n});\n";
  const start = "test('adds two numbers', () => {\n  assert.equal(add(1, 2), 3);\n});\n";
  const first = { name: 'adds two numbers' };

  it('is no added one, so the kill of a strengthened test proves the round', async () => {
    const end = await proveSurvivorRound({
      round: strengthened,
      files: {
        [testFile]: { before: start, after: start.replace('add(1, 2), 3', 'add(-1, -2), -3') },
        [floorFile]: { before: floors, after: floors },
      },
      listed: ['src/add.mjs', testFile, floorFile],
      onCode: tapTests(first, { name: 'floors' }),
      mutated: ({ path }) =>
        ran(
          tapTests(
            { ...first, failsAt: { file: join(path, testFile), line: 1 } },
            { name: 'floors' },
          ),
        ),
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: { shownBy: ['adds two numbers'] } });
  });
});

describe('a new test of the name of one in a file only the step changed, on pytest JUnit', () => {
  const wrong = ['def test_zero():', '    assert add(0, 0) == 1'];
  /** pytest's JUnit of both files, the new test failing when asked. */
  const report = (newFails: boolean) =>
    junitTests(
      testsuite(
        'pytest',
        testcase({ classname: 'tests.test_add', name: 'test_zero' }),
        testcase({
          classname: 'tests.test_new',
          name: 'test_zero',
          ...(newFails ? { failure: { message: 'assert 0 == 1' } } : {}),
        }),
      ),
    );

  it('is an added one, so its own failure on the code proves the round red', async () => {
    const end = await proveSurvivorRound({
      first: newFile('tests/test_add.py', older),
      round: newFile('tests/test_new.py', wrong),
      files: {
        'tests/test_add.py': { before: fileText(older), after: fileText(older) },
        'tests/test_new.py': { after: fileText(wrong) },
      },
      listed: ['tests/test_add.py', 'tests/test_new.py'],
      map: junitMap({ name: 'api', tests: ['tests/**'] }),
      onCode: report(true),
      mutated: () => ran(report(false)),
    });
    assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
  });
});

describe('a survivor round whose test files cannot be read to place a test', () => {
  it('stops on its environment, naming the file', async () => {
    const end = await proveSurvivorRound({
      first: newFile('tests/test_add.py', older),
      round: newFile('tests/test_new.py', older),
      listed: ['tests/AddTests.cs'],
      files: { 'tests/AddTests.cs': { after: undefined as unknown as string } },
      map: junitMap({ name: 'api', tests: ['tests/**'] }),
      onCode: junitTests(
        testsuite('s', testcase({ classname: 'Calc.AddTests', name: 'Adds_zero' })),
      ),
    });
    assert.ok(end.ending.kind === 'blocked', JSON.stringify(end.ending));
    assert.match(end.ending.summary, /cannot be placed at b+: tests\/AddTests\.cs cannot be read/);
  });
});

describe('what a file declares of a reported test', () => {
  it('knows a C# method by a display name that adds its class and arguments', () => {
    const text = 'public class AddTests\n{\n    public void Adds(int a)\n    {\n        a++;\n';
    assert.equal(lineOutsideTests(text, [5], ['Calc.AddTests.Adds(a: 1)']), undefined);
  });

  it('takes an enclosing line that opens no group, such as a loop, for none', () => {
    const text = [
      "describe('addition', () => {",
      '  for (const n of [1, 2]) {',
      "    it('works', () => {",
      '      assert.ok(add(n, 0));',
      '    });',
      '  }',
      '});',
      "describe('clamping', () => {",
      "  it('works', () => {",
      '    assert.ok(clamp(1));',
      '  });',
      '});',
    ].join('\n');
    const test = { name: 'works', groups: ['addition'] };
    assert.equal(lineOutsideTests(text, [4, 10], [test]), 10);
  });

  it('counts every test of a name as added when two claim the one declaration', () => {
    const reports = unplacedReport('test_zero', 'test_zero').map((report) => ({
      ...report,
      tests: report.tests.map((test, at) => ({ ...test, classname: `tests.m${at}.TestAdd` })),
    }));
    const atStart = ['class TestAdd:\n    def test_zero(self):\n        pass\n'];
    assert.deepEqual(testsAddedBy(reports, [], '/work', false, atStart), [
      'tests.m0.TestAdd > test_zero',
      'tests.m1.TestAdd > test_zero',
    ]);
  });
});
