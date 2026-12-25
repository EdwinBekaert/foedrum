// A survivor round whose report names no file for a test, as pytest's and xunit's: the test's file
// is the one its classname fits, and an older `def` or C# test is no added one. Through
// createMappedProof on fakes; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { ReportedTest } from '../../src/formats/test-report.ts';
import { proveSurvivorRound, ran } from '../helpers/later-round-proof.ts';
import {
  fileText,
  junitMap,
  junitTests,
  newFile,
  noKill,
  provenByKill,
  rewritten,
  testcase,
  testsuite,
} from '../helpers/later-round-reports.ts';

const oneModule = junitMap({ name: 'api', tests: ['tests/**'] });

/**
 * The red proof of a survivor round that wrote `to` over lines of the test file at `path`, and added
 * no test. `others` are the other files git lists, with their lines. `onCode` is what the round's
 * code gives, else every test passes; `onSurvivor` is what the run of the survivor gives.
 */
const prove = ({
  path,
  lines,
  to,
  onCode,
  onSurvivor = onCode,
  others = {},
  map = oneModule,
  module,
}: {
  path: string;
  lines: readonly string[];
  to: Readonly<Record<number, string>>;
  onCode: ReportedTest[];
  onSurvivor?: ReportedTest[];
  others?: Record<string, readonly string[]>;
  map?: MapRead;
  module?: string;
}) => {
  const { round, after } = rewritten(path, lines, to);
  const unchanged = Object.entries(others).map(([file, held]) => [
    file,
    { before: fileText(held), after: fileText(held) },
  ]);
  return proveSurvivorRound({
    first: newFile(path, lines),
    round,
    files: { ...Object.fromEntries(unchanged), [path]: { before: fileText(lines), after } },
    listed: ['src/add.mjs', path, ...Object.keys(others)],
    map,
    ...(module === undefined ? {} : { module }),
    onCode,
    mutated: () => ran(onSurvivor, module),
  });
};

const python = [
  'def test_zero():',
  '    assert add(0, 0) == 0',
  '',
  '',
  'def test_one():',
  '    assert add(0, 1) == 1',
];
const stronger = { 2: '    assert add(-1, 1) == 0' };

/** pytest's JUnit of two tests of `classname`, the first failing with `message` when given. */
const pytest = (classname: string, message?: string): ReportedTest[] =>
  junitTests(
    testsuite(
      'pytest',
      testcase({
        classname,
        name: 'test_zero',
        ...(message === undefined ? {} : { failure: { message } }),
      }),
      testcase({ classname, name: 'test_one' }),
    ),
  );

const pythonRound = (classname: string, path = 'tests/test_add.py') => ({
  path,
  lines: python,
  to: stronger,
  onCode: pytest(classname),
  onSurvivor: pytest(classname, 'assert -1 == 0'),
});

const pythonClass = [
  'class TestAdd:',
  '    def test_zero(self):',
  '        assert add(0, 0) == 0',
  '    def test_one(self):',
  '        assert add(0, 1) == 1',
];

/** A refusal of an older test that fails on the round's own code, whatever its full path. */
const olderFails = (end: Awaited<ReturnType<typeof prove>>, name: RegExp): void => {
  assert.ok(end.ending.kind === 'failed', JSON.stringify(end.ending));
  assert.match(
    end.ending.reason,
    /^the red proof of step gauge failed: test "[^"]*" fails on the round's own code/,
  );
  assert.match(end.ending.reason, name);
};

describe('a pytest test whose report names no file', () => {
  it('counts as killing a survivor, in a file the round changed, in a round that added no test', async () => {
    const end = await prove(pythonRound('tests.test_add'));
    provenByKill(end.ending, /test_zero/);
  });

  it("is found from a module's folder, where pytest ran, by its classname with a class", async () => {
    const classname = 'tests.test_add.TestAdd';
    const end = await prove({
      ...pythonRound(classname, 'services/calc/tests/test_add.py'),
      lines: pythonClass,
      to: { 3: '        assert add(-1, 1) == 0' },
      others: { 'services/other/tests/test_add.py': pythonClass },
      map: junitMap(
        { name: 'calc', tests: ['services/calc/tests/**'] },
        { name: 'other', tests: ['services/other/tests/**'] },
      ),
      module: 'calc',
    });
    provenByKill(end.ending, /test_zero/);
  });

  it("fits a file by whole folder names, not by the end of a folder's name", async () => {
    const end = await prove({
      ...pythonRound('tests.test_add'),
      others: { 'othertests/test_add.py': python },
      map: junitMap({ name: 'api', tests: ['tests/**', 'othertests/**'] }),
    });
    provenByKill(end.ending, /test_zero/);
  });

  it('stays unplaced, and its round is refused, when its classname fits no file', async () => {
    const end = await prove(pythonRound('tests.test_gone'));
    assert.deepEqual(end.ending, noKill);
  });

  it('stays unplaced, and its round is refused, when its classname fits two files', async () => {
    const end = await prove({
      ...pythonRound('tests.test_add', 'a/tests/test_add.py'),
      others: { 'b/tests/test_add.py': python },
      map: junitMap({ name: 'api', tests: ['a/tests/**', 'b/tests/**'] }),
    });
    assert.deepEqual(end.ending, noKill);
  });

  it("is not the round's own when it is older and fails, though the round changed its file", async () => {
    const end = await prove({
      ...pythonRound('tests.test_add'),
      onCode: pytest('tests.test_add', 'assert -1 == 0'),
    });
    olderFails(end, /test_zero/);
  });

  it("is not the round's own when it is an older test reported with a parameter", async () => {
    const reported = (message?: string): ReportedTest[] =>
      junitTests(
        testsuite(
          'pytest',
          testcase({
            classname: 'tests.test_add',
            name: 'test_zero[1]',
            ...(message === undefined ? {} : { failure: { message } }),
          }),
          testcase({ classname: 'tests.test_add', name: 'test_zero[2]' }),
        ),
      );
    const end = await prove({
      path: 'tests/test_add.py',
      lines: [
        '@pytest.mark.parametrize("n", [1, 2])',
        'def test_zero(n):',
        '    assert add(n, -n) == 0',
      ],
      to: { 3: '    assert add(-n, n) == 0' },
      onCode: reported('assert -1 == 0'),
    });
    olderFails(end, /test_zero\[1\]/);
  });
});

const addTests = 'tests/AddTests.cs';
const csharp = [
  'public class AddTests',
  '{',
  '    [Fact]',
  '    public void Adds_zero()',
  '    {',
  '        Assert.Equal(0, Calc.Add(0, 0));',
  '    }',
  '    [Fact]',
  '    public void Adds_one()',
  '    {',
  '        Assert.Equal(1, Calc.Add(0, 1));',
  '    }',
  '}',
];
const declaring = (name: string): string[] => [`public partial class ${name}`, '{', '}'];

/** xunit's JUnit of the two tests of `csharp`, under the class `type`. */
const xunit = (fails: boolean, type = 'Calc.Tests.AddTests'): ReportedTest[] =>
  junitTests(
    testsuite(
      'Calc.Tests',
      testcase({
        classname: type,
        name: 'Adds_zero',
        ...(fails ? { failure: { message: 'Assert.Equal() Failure: Values differ' } } : {}),
      }),
      testcase({ classname: type, name: 'Adds_one' }),
    ),
  );

const csharpRound = (type?: string) => ({
  path: addTests,
  lines: csharp,
  to: { 6: '        Assert.Equal(0, Calc.Add(-1, 1));' },
  onCode: xunit(false, type),
  onSurvivor: xunit(true, type),
});

describe('an xunit test whose report names no file', () => {
  it('is placed in the one test file that declares its class, not in a code file that does', async () => {
    const end = await prove({
      ...csharpRound(),
      others: {
        'tests/ClampTests.cs': declaring('ClampTests'),
        'src/AddTests.cs': declaring('AddTests'),
      },
    });
    provenByKill(end.ending, /Adds_zero/);
  });

  it("is placed in its module's file, when another module's test file declares the class too", async () => {
    const end = await prove({
      ...csharpRound(),
      others: { 'other/tests/AddTests.cs': declaring('AddTests') },
      map: junitMap(
        { name: 'api', tests: ['tests/**'] },
        { name: 'other', tests: ['other/tests/**'] },
      ),
      module: 'api',
    });
    provenByKill(end.ending, /Adds_zero/);
  });

  it('is placed beside a test file whose class only starts with its name', async () => {
    const end = await prove({
      ...csharpRound(),
      others: { 'tests/AddTestsBase.cs': declaring('AddTestsBase') },
    });
    provenByKill(end.ending, /Adds_zero/);
  });

  it('stays unplaced, and its round is refused, when two test files declare its class', async () => {
    const end = await prove({
      ...csharpRound(),
      others: { 'tests/AddTestsToo.cs': declaring('AddTests') },
    });
    assert.deepEqual(end.ending, noKill);
  });

  it('stays unplaced, and its round is refused, when no test file declares its class', async () => {
    const end = await prove(csharpRound('Calc.Tests.GoneTests'));
    assert.deepEqual(end.ending, noKill);
  });

  it("is not the round's own when it is older and fails, though the round changed its file", async () => {
    const end = await prove({ ...csharpRound(), onCode: xunit(true) });
    olderFails(end, /Adds_zero/);
  });

  it("is not the round's own when it is an older async test", async () => {
    const lines = csharp.map((line) =>
      line.replace('public void Adds_zero', 'public async Task Adds_zero'),
    );
    const end = await prove({ ...csharpRound(), lines, onCode: xunit(true) });
    olderFails(end, /Adds_zero/);
  });
});
