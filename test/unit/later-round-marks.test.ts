// Which untyped JUnit failures are a survivor round's own red test: node's, by the thrown error's
// code, and pytest's and xunit's, by how the message starts. The node and pytest reports are those
// recorded in test/fixtures/; the xunit ones are written in the shapes its reporters give. Through
// createMappedProof on fakes; no process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { MapRead } from '../../src/checks/test-map.ts';
import type { ReportedTest } from '../../src/formats/test-report.ts';
import {
  passing,
  proveSurvivorRound,
  ran,
  testFile,
  worktreePath,
} from '../helpers/later-round-proof.ts';
import {
  appended,
  fileText,
  junitMap,
  junitTests,
  newFile,
  testcase,
  testsuite,
} from '../helpers/later-round-reports.ts';

type Proven = Awaited<ReturnType<typeof proveSurvivorRound>>;

/**
 * The red proof of a survivor round that added `added` to the test file at `path`, where the run of
 * its code reports `onCode`.
 */
const prove = ({
  path,
  lines,
  added,
  onCode,
  map,
}: {
  path: string;
  lines: readonly string[];
  added: readonly string[];
  onCode: ReportedTest[];
  map?: MapRead;
}): Promise<Proven> => {
  const { round, after } = appended(path, lines, added);
  return proveSurvivorRound({
    first: newFile(path, lines),
    round,
    files: { [path]: { before: fileText(lines), after } },
    listed: ['src/add.mjs', path],
    ...(map === undefined ? {} : { map }),
    onCode,
    mutated: () => ran([passing('adds zero')]),
  });
};

const provenRed = (end: Proven): void => {
  assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
};

const reasonOf = (end: Proven): string => (end.ending.kind === 'failed' ? end.ending.reason : '');

/** The refusal of a new test that fails on the round's code as no red test of its own. */
const refusedAsCrash = (end: Proven): void => {
  assert.match(
    reasonOf(end),
    /^the red proof of step gauge failed: new test "[^"]*" fails on the round's own code/,
    JSON.stringify(end.ending),
  );
};

const recorded = (path: string): ReportedTest[] =>
  junitTests(
    readFileSync(path, 'utf8')
      .replace(/^<\?xml[^>]*>/, '')
      .replace(/<\/?testsuites>/g, '')
      .replaceAll('/work/app', worktreePath),
  );

const named = (tests: ReportedTest[], name: string): ReportedTest[] => {
  const found = tests.filter((test) => test.name === name);
  assert.ok(found.length > 0, `the recorded report has no test ${name}`);
  return found;
};

const pytestMap = junitMap({ name: 'api', tests: ['tests/**'] });

/** A round that added the pytest test `name`, run as the recorded report has it. */
const provePytest = (name: string) =>
  prove({
    path: 'tests/test_add.py',
    lines: ['def test_zero():', '    assert add(0, 0) == 0'],
    added: ['', `def ${name}():`, '    assert add(1, 2) == 3'],
    onCode: named(recorded('test/fixtures/pytest-junit/report.xml'), name),
    map: pytestMap,
  });

describe("a survivor round's new pytest test, in the report a pytest run wrote", () => {
  it('is its own red test when a bare assert failed, the report naming no file', async () => {
    provenRed(await provePytest('test_sum'));
  });

  it('is its own red test when the message starts with AssertionError', async () => {
    provenRed(await provePytest('test_raises_an_assertion_error'));
  });

  it('is refused when it crashes with a ValueError whose message reads like an assert', async () => {
    refusedAsCrash(await provePytest('test_value_error_quoting_an_assert'));
  });

  it('is refused when only a later line of its ValueError reads like an assert', async () => {
    refusedAsCrash(await provePytest('test_value_error_quoting_an_assert_on_a_later_line'));
  });

  it('is refused when its assert failed and its teardown crashed as well', async () => {
    refusedAsCrash(await provePytest('test_assert_and_teardown_error'));
  });

  it('is refused for a load error when its failed assert quotes one', async () => {
    const reason = reasonOf(await provePytest('test_assert_quoting_a_load_error'));
    // The reason is not printed: it quotes a load error, which the red proof of this suite reads.
    assert.ok(
      reason.startsWith(
        'the red proof of step gauge failed: the run has a load, compile, import or collection error: ',
      ),
      'the round should be refused for a load error',
    );
  });
});

/** A round that added the node test `name`, run as the recorded report has it. */
const proveNode = (name: string) =>
  prove({
    path: testFile,
    lines: ["test('adds zero', () => {", '  assert.equal(add(0, 0), 0);', '});'],
    added: [`test('${name}', () => {`, '  assert.equal(add(1, 2), 3);', '});'],
    onCode: named(recorded('test/fixtures/node-test-junit/report.xml'), name),
  });

describe("a survivor round's new node test, in the JUnit report node wrote", () => {
  it('is its own red test when the error it threw has the code of a failed assertion', async () => {
    provenRed(await proveNode('fails an assert'));
  });

  it('is refused for a thrown Error, whatever assert its message reads like', async () => {
    for (const name of [
      'throws an error that reads as a failed assert',
      'throws an error that reads as a compared assert',
      'throws an error that reads as an xunit assert',
    ]) {
      refusedAsCrash(await proveNode(name));
    }
  });

  it('is refused for a thrown Error that only quotes the assertion code in its message', async () => {
    for (const name of [
      'throws an error that quotes the assertion code',
      'throws an error that quotes the assertion code on a line of its own',
    ]) {
      refusedAsCrash(await proveNode(name));
    }
  });

  it('is refused for a thrown Error whose cause alone is an assertion error', async () => {
    refusedAsCrash(await proveNode('throws an error whose cause is an assertion error'));
  });
});

const csharp = [
  'public partial class AddTests',
  '{',
  '    [Fact]',
  '    public void Adds_zero()',
  '    {',
  '        Assert.Equal(0, Calc.Add(0, 0));',
  '    }',
  '}',
];
const added = [
  'public partial class AddTests',
  '{',
  '    [Fact]',
  '    public void Shows_the_sum()',
  '    {',
  '        Assert.Equal(3, Calc.Add(1, 2));',
  '    }',
  '}',
];
const xunitTest = { classname: 'Calc.Tests.AddTests', name: 'Shows_the_sum' };

/** A round that added an xunit test, which the report has as `tests`. */
const proveXunit = (tests: ReportedTest[], lines: readonly string[] = csharp) =>
  prove({ path: 'tests/AddTests.cs', lines, added, onCode: tests, map: pytestMap });

const failingWith = (failure: {
  message: string;
  type?: string;
  element?: 'failure' | 'error';
}): ReportedTest[] => junitTests(testsuite('Calc.Tests', testcase({ ...xunitTest, failure })));

const equal = 'Assert.Equal() Failure: Values differ\nExpected: 3\nActual:   0';
const thrown = 'System.InvalidOperationException : Assert.Equal() Failure';

describe("a survivor round's new xunit test", () => {
  const own: [name: string, failure: Parameters<typeof failingWith>[0]][] = [
    ['an untyped failure starts with Assert.Equal() Failure', { message: equal }],
    ['a failure typed `failure` starts with it', { message: equal, type: 'failure' }],
    [
      'a failure typed Xunit.Sdk.EqualException',
      { message: equal, type: 'Xunit.Sdk.EqualException' },
    ],
    ['another assert of xunit failed', { message: 'Assert.True() Failure' }],
  ];
  for (const [name, failure] of own) {
    it(`is its own red test when ${name}`, async () => {
      provenRed(await proveXunit(failingWith(failure)));
    });
  }

  const crashes: [name: string, failure: Parameters<typeof failingWith>[0]][] = [
    ['an untyped failure quotes an assert after an exception type', { message: thrown }],
    ['a failure typed `failure` does so', { message: thrown, type: 'failure' }],
    ['an untyped failure says only boom', { message: 'boom' }],
    ['a failure typed `failure` names no assert', { message: 'the sum is wrong', type: 'failure' }],
    ['an untyped message only starts like the word assert', { message: 'assertion count is off' }],
    [
      'its type is an exception that is no assert',
      { message: equal, type: 'System.InvalidOperationException' },
    ],
    [
      'xunit fails it for running out of time',
      { message: 'Test execution timed out', type: 'Xunit.Sdk.TestTimeoutException' },
    ],
    ['the report has an error, not a failure', { message: equal, element: 'error' }],
  ];
  for (const [name, failure] of crashes) {
    it(`is refused when ${name}`, async () => {
      refusedAsCrash(await proveXunit(failingWith(failure)));
    });
  }

  it('is refused when an error stands beside its failed assert', async () => {
    const both = `<testcase classname="${xunitTest.classname}" name="${xunitTest.name}"><failure message="Assert.Equal() Failure"/><error message="boom"/></testcase>`;
    refusedAsCrash(await proveXunit(junitTests(testsuite('Calc.Tests', both))));
  });

  it('is an added one though the name of an older method ends with its name', async () => {
    const lines = csharp.map((line) => line.replace('Adds_zero', 'Also_Shows_the_sum'));
    provenRed(await proveXunit(failingWith({ message: equal }), lines));
  });
});
