// The red proof's load errors (docs/design/checks/red-proof.md): a run that shows a load, compile,
// import or collection error proves nothing red, in the languages and runners a Brewery is likely
// to use, and a failed assertion that only quotes such a text is no load error.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { judgeMapped } from '../../src/checks/red-proof.ts';
import type { EffectiveModule } from '../../src/checks/test-map.ts';
import { parseJunit } from '../../src/formats/junit.ts';
import { parseTap } from '../../src/formats/tap.ts';
import type { ReadReport, TestReport } from '../../src/formats/test-report.ts';
import type { DiffFile } from '../../src/formats/unified-diff.ts';
import { recordedTap } from '../helpers/node-test-tap.ts';

const readable = (parsed: ReadReport): TestReport => {
  assert.ok(parsed.readable, parsed.readable ? '' : parsed.reason);
  return parsed.report;
};
const tap = (...lines: string[]) => readable(parseTap(lines.join('\n')));
const junit = (text: string) => readable(parseJunit(text));

const modules: EffectiveModule[] = [
  {
    module: {
      name: 'app',
      code: ['src/**'],
      tests: { paths: ['test/**'] },
      testReport: { format: 'tap', path: 'test.tap' },
      coverage: 'none',
    },
    added: false,
  },
];

// The Gauger's commit: a test file and a stub that throws.
const gauged: DiffFile[] = [
  {
    newPath: 'test/add.test.mjs',
    added: ["test('adds two numbers', () => {", '  assert.equal(add(1, 2), 3);', '});'],
    addedAt: [1, 2, 3],
    removed: [],
  },
  {
    newPath: 'src/add.mjs',
    added: ["export const add = () => { throw new Error('not implemented'); };"],
    addedAt: [1],
    removed: [],
  },
];

const failing = (n: number, name: string, error: string) => [
  `not ok ${n} - ${name}`,
  '  ---',
  `  error: '${error}'`,
  '  ...',
];

// What node writes for a failed assertion in the step's test file: the diagnostic block carries
// `code: 'ERR_ASSERTION'`, whatever the message, expected or actual text says.
const assertionFailing = (n: number, name: string, message: string, expected: string) => [
  `not ok ${n} - ${name}`,
  '  ---',
  '  duration_ms: 1.2',
  "  type: 'test'",
  "  location: '/work/app/test/add.test.mjs:1:1'",
  "  failureType: 'testCodeFailure'",
  `  error: '${message}'`,
  "  code: 'ERR_ASSERTION'",
  "  name: 'AssertionError'",
  `  expected: '${expected}'`,
  "  actual: 'not implemented'",
  "  operator: 'strictEqual'",
  '  ...',
];

const judge = (report: TestReport, diff: DiffFile[] = gauged) =>
  judgeMapped({
    reports: [report],
    unreported: [],
    diff,
    modules,
    root: '/work/app',
    foldCase: false,
  });

const why = (report: TestReport): string => {
  const verdict = judge(report);
  assert.equal(verdict.proven, false, 'the red proof should fail');
  return verdict.proven ? '' : verdict.why;
};

describe('the red proof refuses a load error (regression tests)', () => {
  it('refuses a run with a compile error, even when every test the step added fails', () => {
    const report = tap(
      ...failing(1, 'adds two numbers', 'not implemented'),
      '# file:///work/app/test/broken.test.mjs:2',
      "# SyntaxError: The requested module './add.mjs' does not provide an export named 'nope'",
      ...failing(2, 'test/broken.test.mjs', 'test failed'),
    );
    assert.equal(
      why(report),
      "the run has a load, compile, import or collection error: SyntaxError: The requested module './add.mjs' does not provide an export named 'nope'",
    );
  });

  it("refuses a load error in a test's own failure, and a compiler's or a collector's", () => {
    const loadErrors = [
      "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/work/app/src/add.mjs'",
      "src/add.ts(3,1): error TS2304: Cannot find name 'add'.",
      "ImportError: cannot import name 'add' from 'app'",
      "NameError: name 'add' is not defined",
      'AddTests.cs(12,9): error CS0103: The name Add does not exist',
      'error: cannot find symbol',
      'Test suite failed to run',
      'ERROR collecting tests/test_add.py',
      'error: could not compile `app` due to previous error',
      'ReferenceError: add is not defined',
      "ModuleNotFoundError: No module named 'app'",
      "Error: the module './add.mjs' does not provide an export named 'add'",
      'Interrupted: 2 errors during collection',
      'pytest: collection error in tests/test_add.py',
      'java.lang.NoClassDefFoundError: Add',
      'java.lang.ClassNotFoundException: AddTest',
      'add.c:3: compile error',
      'AddTest.java: compilation failed',
      'error: failed to compile add.c',
      // .NET's assembly and type load failures, as xunit writes them.
      "System.IO.FileLoadException : Could not load file or assembly 'C:\\work\\app\\bin\\Calc.dll'. This file is blocked by an application control policy. (0x800711C7)",
      "System.IO.FileLoadException : Could not load file or assembly 'C:\\work\\app\\bin\\Calc.dll'. Dit bestand is geblokkeerd door een beleid voor toepassingsbeheer. (0x800711C7)",
      "System.IO.FileNotFoundException : Could not load file or assembly 'Calc, Version=2.0.0.0, Culture=neutral, PublicKeyToken=null'. The system cannot find the file specified.",
      "System.IO.FileNotFoundException: Could not load file or assembly 'Calc, Version=2.0.0.0, Culture=neutral, PublicKeyToken=null'. The system cannot find the file specified.",
      "System.BadImageFormatException : Bad IL format. The format of the file 'C:\\work\\app\\bin\\Calc.dll' is invalid.",
      "System.TypeLoadException : Could not resolve type 'Calc.Missing' in assembly 'Calc.Tests, Version=1.0.0.0, Culture=neutral, PublicKeyToken=null'.",
    ];
    for (const line of loadErrors) {
      const report = tap(
        ...failing(1, 'adds two numbers', line),
        ...failing(2, 'adds a negative number', 'not implemented'),
      );
      assert.match(why(report), /load, compile, import or collection error/, line);
    }
  });

  it('refuses a .NET load failure by its type when the runtime localizes its message', () => {
    const report = tap(
      ...failing(
        1,
        'adds two numbers',
        "System.IO.FileLoadException : Kan bestand of assembly 'C:\\work\\app\\bin\\Calc.dll' niet laden. (0x800711C7)",
      ),
    );
    assert.match(why(report), /load, compile, import or collection error/);
  });

  it("refuses .NET's own text of a load failure, without xunit's space before the colon", () => {
    const report = tap(
      ...failing(
        1,
        'adds two numbers',
        "System.TypeLoadException: Could not resolve type 'Calc.Missing' in assembly 'Calc.Tests, Version=1.0.0.0, Culture=neutral, PublicKeyToken=null'.",
      ),
    );
    assert.match(why(report), /load, compile, import or collection error/);
  });

  it('refuses a JUnit report with a collection error', () => {
    const report = junit(`<testsuite>
      <testcase name="adds two numbers"><error message="not implemented"/></testcase>
      <testcase classname="" name="tests.test_other"><error message="collection failure"/></testcase>
    </testsuite>`);
    assert.equal(
      why(report),
      'the run has a load, compile, import or collection error: collection failure',
    );
  });
});

describe('the red proof refuses a load failure that is no failed assertion (regression tests)', () => {
  it('refuses a test file that fails to import, though a test of the step fails on its assertion', () => {
    const report = tap(
      ...assertionFailing(1, 'adds two numbers', 'not implemented', '3'),
      "# Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/work/app/src/missing.mjs' imported from /work/app/test/broken.test.mjs",
      '# Subtest: broken.test.mjs',
      'not ok 2 - broken.test.mjs',
      '  ---',
      "  failureType: 'testCodeFailure'",
      '  exitCode: 1',
      "  error: 'test failed'",
      '  ...',
    );
    assert.equal(
      why(report),
      "the run has a load, compile, import or collection error: Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/work/app/src/missing.mjs' imported from /work/app/test/broken.test.mjs",
    );
  });

  it('refuses a JUnit failure whose type is an import error, not an assertion', () => {
    // What a runner writes when the code under test throws the load error itself.
    const report = junit(`<testsuite>
      <testcase classname="test/add.test.mjs" name="adds two numbers"><failure message="cannot import name 'add' from 'app'" type="ImportError">ImportError: cannot import name 'add' from 'app'</failure></testcase>
    </testsuite>`);
    assert.match(
      why(report),
      /^the run has a load, compile, import or collection error: ImportError/,
    );
  });

  it('refuses a test that fails because an import it runs throws ERR_MODULE_NOT_FOUND', () => {
    const report = tap(
      'not ok 1 - adds two numbers',
      '  ---',
      "  location: '/work/app/test/add.test.mjs:1:1'",
      "  failureType: 'testCodeFailure'",
      '  error: "Cannot find module \'/work/app/src/missing.mjs\' imported from /work/app/test/add.test.mjs"',
      "  code: 'ERR_MODULE_NOT_FOUND'",
      "  name: 'Error'",
      '  ...',
    );
    assert.match(
      why(report),
      /^the run has a load, compile, import or collection error: .*Cannot find module/,
    );
  });
});

const adding = (path: string): DiffFile[] => [
  { newPath: path, added: ["test('adds two numbers', () => {"], addedAt: [1], removed: [] },
];

describe("the red proof reads a file that never loaded in node's JUnit report (#2414)", () => {
  const recorded = (name: string): TestReport =>
    junit(readFileSync(`test/fixtures/node-test-junit/${name}.xml`, 'utf8'));

  it('refuses a file that failed as a whole with none of its tests reported', () => {
    assert.deepEqual(judge(recorded('unloaded'), adding('test/unloaded.test.mjs')), {
      proven: false,
      why: 'the run has a load, compile, import or collection error: test/unloaded.test.mjs failed with none of its tests reported, and the report does not say why',
    });
  });

  it('takes no file that failed after a test of it ran for one, nor a test that throws the same text (regression test)', () => {
    const report = recorded('loaded');
    assert.deepEqual(
      report.tests.map(({ name, result }) => [name, result]),
      [
        ['passes before its file fails', 'passed'],
        ['test/loaded.test.mjs', 'failed'],
        ['throws the text of a failed file', 'failed'],
      ],
    );
    for (const path of ['test/loaded.test.mjs', 'test/thrown.test.mjs']) {
      assert.deepEqual(judge(report, adding(path)), { proven: true }, path);
    }
  });
});

// These tests compare only the verdict's flag, never the verdict: while the rule is missing, the
// verdict's `why` quotes the text this suite's reports hold, and a failure that printed it would
// itself read as a load error to the red proof. The names say the case without the text.
const provenRed = (report: TestReport, diff: DiffFile[] = gauged): boolean =>
  judge(report, diff).proven;

describe('the red proof takes no failed assertion for a load error', () => {
  it('proves red a failed assert.match whose message names the reasons a run may not start', () => {
    // The near miss of 2026-11-30: the test loaded, ran and failed on its assertion.
    const report = tap(
      ...assertionFailing(
        1,
        'adds two numbers',
        'the reason names a missing file, import or compile error',
        'a missing file, import or compile error',
      ),
    );
    assert.equal(provenRed(report), true, 'a failed assertion should prove the run red');
  });

  it('proves red a failed assert.equal whose expected text names a module that is not found', () => {
    const report = tap(
      ...assertionFailing(
        1,
        'reports a missing module',
        'Expected values to be strictly equal',
        'Cannot find module ./add.mjs',
      ),
    );
    assert.equal(provenRed(report), true, 'a failed assertion should prove the run red');
  });

  it('proves red a failed assertion whose message quotes the name of a syntax failure', () => {
    const report = tap(
      ...assertionFailing(1, 'parses bad JSON', 'Expected SyntaxError: Unexpected token', 'ok'),
    );
    assert.equal(provenRed(report), true, 'a failed assertion should prove the run red');
  });

  it('proves red a JUnit assertion failure whose message quotes the name of an import failure', () => {
    // What vitest writes: the failure's type names the assertion, its message quotes the text.
    const report = junit(`<testsuite>
      <testcase classname="test/add.test.mjs" name="reports a failed load"><failure message="expected 'not implemented' to be 'ImportError: cannot import name add'" type="AssertionError">AssertionError: expected 'not implemented' to be 'ImportError: cannot import name add'</failure></testcase>
    </testsuite>`);
    assert.equal(provenRed(report), true, 'a failed assertion should prove the run red');
  });
});

describe('the red proof takes no output of tests that ran for a load error (#2415)', () => {
  const logs = recordedTap('logs');
  const logged = '# ignoring bad config: SyntaxError: ';

  it("proves red node's TAP in which an older passing test logged the error it handled", () => {
    assert.ok(logs.includes(logged));
    assert.equal(provenRed(tap(logs), adding('test/red.test.mjs')), true);
  });

  it("refuses node's TAP of a file that did not load, beside such a test (regression test)", () => {
    const report = tap(recordedTap('logs-and-load-error'));
    assert.equal(provenRed(report, adding('test/unloaded.test.mjs')), false);
  });

  it('refuses the text of a TAP report that node did not write whole (regression test)', () => {
    // Another runner's comments may be its own, so one point node did not write keeps the text.
    const report = tap(logs, 'ok 3 - a point of another runner');
    assert.equal(provenRed(report, adding('test/red.test.mjs')), false);
  });

  const lost = 'java.lang.ClassNotFoundException: Plugin';
  const redSuite =
    '<testsuite name="AddTest"><testcase name="adds two numbers"><failure type="AssertionFailedError"/></testcase></testsuite>';

  it('proves red a JUnit report in which a suite of passing tests logged one', () => {
    const report = junit(
      `<testsuites>${redSuite}<testsuite name="PluginTest"><testcase name="falls back"/><system-err>${lost}</system-err></testsuite></testsuites>`,
    );
    assert.equal(provenRed(report), true);
  });

  it('refuses the output of a JUnit suite no test ran in (regression test)', () => {
    const report = junit(
      `<testsuites>${redSuite}<testsuite name="PluginTest"><system-err>${lost}</system-err></testsuite></testsuites>`,
    );
    assert.equal(provenRed(report), false);
  });

  // The adapter logs what it could not load beside what the tests of the other classes print.
  const xunit = (line: string): TestReport =>
    junit(`<testsuites><testsuite name="Calc.dll"><testcase name="adds two numbers"><failure type="failure" message="Assert.Equal() Failure"/></testcase><testcase name="falls back"/><system-out>
[xUnit.net 00:00:00.01] xUnit.net VSTest Adapter v2.8.2+699d445a1a (64-bit .NET 9.0.23)
${line}
</system-out></testsuite></testsuites>`);
  const unloadable = 'System.IO.FileLoadException: Could not load file or assembly';

  it('proves red an xUnit suite whose test printed one', () => {
    assert.equal(provenRed(xunit(unloadable)), true);
  });

  it("refuses one in a line of xUnit's own adapter (regression test)", () => {
    for (const start of ['[xUnit.net 00:00:00.49]     ', 'Error - [xUnit.net 00:00:00.49]     ']) {
      assert.equal(provenRed(xunit(`${start}${unloadable}`)), false, start);
    }
  });
});

describe('the red proof takes no quoted load text for a load error (regression tests)', () => {
  it('proves red a FileNotFoundException of a file, not of an assembly', () => {
    const report = tap(
      ...failing(
        1,
        'adds two numbers',
        "System.IO.FileNotFoundException : Could not find file 'C:\\work\\app\\data.txt'.",
      ),
    );
    assert.deepEqual(judge(report), { proven: true });
  });

  it("proves red an xunit assertion whose expected value quotes .NET's load message", () => {
    // xunit's text when a test expects the message and the stub returns another one.
    const report = junit(`<testsuite>
      <testcase name="adds two numbers"><failure message="Assert.Equal() Failure: Strings differ&#10;           ↓ (pos 0)&#10;Expected: &quot;Could not load file or assembly 'Plugin'&quot;&#10;Actual:   &quot;not implemented&quot;&#10;           ↑ (pos 0)"/></testcase>
    </testsuite>`);
    assert.deepEqual(judge(report), { proven: true });
  });

  it('does not take a .NET test that expects a load failure for one when it fails on an assertion', () => {
    // xunit's text when the stub throws something else: it names the expected type, after typeof.
    const report = junit(`<testsuite>
      <testcase classname="Calc.Tests.LoaderTests" name="throws a TypeLoadException for a missing type"><failure message="Assert.Throws() Failure: Exception type was not an exact match&#10;Expected: typeof(System.TypeLoadException)&#10;Actual:   typeof(System.NotImplementedException)&#10;---- System.NotImplementedException : The method or operation is not implemented."/></testcase>
    </testsuite>`);
    assert.deepEqual(judge(report), { proven: true });
  });

  it("does not take a test's name for a load error: node names each test in a comment", () => {
    const report = tap(
      '# Subtest: throws a SyntaxError on bad JSON',
      'ok 1 - throws a SyntaxError on bad JSON',
      '# Subtest: adds two numbers',
      ...failing(2, 'adds two numbers', 'not implemented'),
    );
    assert.deepEqual(judge(report), { proven: true });
  });
});
