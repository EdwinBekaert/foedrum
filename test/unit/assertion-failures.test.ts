// Which failed tests a report marks as failed on an assertion (ADR 0535): decided by the field the
// report carries, node's diagnostic `code` and a JUnit failure's `type`, never by words in the
// failure's text, so the red proof can leave a failed assertion's text out of its load-error search
// (the red test of ADR 0017 is one that fails on an assertion or a thrown error).
//
// Each case lists a test the report does mark beside the ones it must not, so a reader that marks
// nothing fails every case. The lists name only the tests, never the fixtures' texts: a failure that
// printed them would itself read as a load error to the red proof.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseJunit } from '../../src/formats/junit.ts';
import { parseTap } from '../../src/formats/tap.ts';
import type { TestReport } from '../../src/formats/test-report.ts';

const tap = (...lines: string[]): TestReport => {
  const parsed = parseTap(lines.join('\n'));
  assert.ok(parsed.readable, parsed.readable ? '' : parsed.reason);
  return parsed.report;
};
const junit = (text: string): TestReport => {
  const parsed = parseJunit(text);
  assert.ok(parsed.readable, parsed.readable ? '' : parsed.reason);
  return parsed.report;
};
const marks = (report: TestReport) =>
  report.tests.map(({ name, assertion }) => [name, assertion === true]);

// A test point as node writes it: the diagnostic block's own keys at the indent of its `---`.
const point = (ok: boolean, n: number, name: string, ...keys: string[]) => [
  `${ok ? 'ok' : 'not ok'} ${n} - ${name}`,
  '  ---',
  ...keys.map((key) => `  ${key}`),
  '  ...',
];

describe("parseTap marks a failed test by its diagnostic block's code", () => {
  it('marks a failure whose code is ERR_ASSERTION, and no other failure, whatever its message says', () => {
    const report = tap(
      ...point(false, 1, 'asserts', "error: 'boom'", "code: 'ERR_ASSERTION'"),
      ...point(false, 2, 'throws', "error: 'boom'", "code: 'ERR_MODULE_NOT_FOUND'"),
      ...point(false, 3, 'fails', "error: 'boom'", "code: 'ERR_TEST_FAILURE'"),
      ...point(false, 4, 'near miss', "error: 'boom'", "code: 'ERR_ASSERTION_FAILED'"),
      ...point(false, 5, 'no code', "error: 'ERR_ASSERTION'"),
    );
    assert.deepEqual(marks(report), [
      ['asserts', true],
      ['throws', false],
      ['fails', false],
      ['near miss', false],
      ['no code', false],
    ]);
  });

  it("marks only a key of the block's own, not a line of a value or a key nested deeper", () => {
    const report = tap(
      ...point(false, 1, 'own key', "error: 'boom'", "code: 'ERR_ASSERTION'"),
      ...point(false, 2, 'quoted in a value', 'error: |-', "  code: 'ERR_ASSERTION'"),
      ...point(false, 3, 'nested', 'cause:', "  code: 'ERR_ASSERTION'"),
    );
    assert.deepEqual(marks(report), [
      ['own key', true],
      ['quoted in a value', false],
      ['nested', false],
    ]);
  });

  it('marks the failures of nested subtests by their own blocks, in a stream node writes', () => {
    const report = tap(
      'TAP version 13',
      '# Subtest: suite',
      '    # Subtest: asserts',
      '    not ok 1 - asserts',
      '      ---',
      "      failureType: 'testCodeFailure'",
      "      error: 'boom'",
      "      code: 'ERR_ASSERTION'",
      '      ...',
      '    # Subtest: throws',
      '    not ok 2 - throws',
      '      ---',
      "      failureType: 'testCodeFailure'",
      "      error: 'boom'",
      "      code: 'ERR_MODULE_NOT_FOUND'",
      '      ...',
      '    1..2',
      'not ok 1 - suite',
      '  ---',
      "  failureType: 'subtestsFailed'",
      "  error: '2 subtests failed'",
      '  ...',
    );
    assert.deepEqual(marks(report), [
      ['asserts', true],
      ['throws', false],
      ['suite', false],
    ]);
  });

  it('marks a failed test only, never a passed one', () => {
    const report = tap(
      ...point(false, 1, 'fails', "code: 'ERR_ASSERTION'"),
      ...point(true, 2, 'passes', "code: 'ERR_ASSERTION'"),
    );
    assert.deepEqual(marks(report), [
      ['fails', true],
      ['passes', false],
    ]);
  });
});

describe("parseJunit marks a failed test by its failure's type", () => {
  const failure = (name: string, element: string) =>
    `<testcase classname="test/add.test.mjs" name="${name}">${element}</testcase>`;

  it('marks a <failure> typed as an assertion error, as vitest, JUnit and JUnit 5 write it', () => {
    const report = junit(`<testsuite>
      ${failure('vitest', '<failure message="boom" type="AssertionError">boom</failure>')}
      ${failure('junit', '<failure message="boom" type="java.lang.AssertionError">boom</failure>')}
      ${failure('junit5', '<failure message="boom" type="org.opentest4j.AssertionFailedError">boom</failure>')}
    </testsuite>`);
    assert.deepEqual(marks(report), [
      ['vitest', true],
      ['junit', true],
      ['junit5', true],
    ]);
  });

  it('marks no <failure> of another type, none without a type, and no <error>', () => {
    const report = junit(`<testsuite>
      ${failure('asserts', '<failure message="boom" type="AssertionError">boom</failure>')}
      ${failure('other type', '<failure message="boom" type="TypeError">boom</failure>')}
      ${failure('import type', '<failure message="boom" type="ImportError">boom</failure>')}
      ${failure('untyped', '<failure message="boom">boom</failure>')}
      ${failure('an error', '<error message="boom" type="AssertionError">boom</error>')}
    </testsuite>`);
    assert.deepEqual(marks(report), [
      ['asserts', true],
      ['other type', false],
      ['import type', false],
      ['untyped', false],
      ['an error', false],
    ]);
  });

  it("takes the type's last name whole: a longer name that merely ends in or holds it is no assertion", () => {
    const report = junit(`<testsuite>
      ${failure('qualified', '<failure message="boom" type="com.acme.AssertionError">boom</failure>')}
      ${failure('longer', '<failure message="boom" type="com.acme.NotAnAssertionError">boom</failure>')}
      ${failure('helper', '<failure message="boom" type="com.acme.AssertionErrorHelper">boom</failure>')}
      ${failure('inside', '<failure message="boom" type="com.AssertionError.Missing">boom</failure>')}
    </testsuite>`);
    assert.deepEqual(marks(report), [
      ['qualified', true],
      ['longer', false],
      ['helper', false],
      ['inside', false],
    ]);
  });

  it('marks a failed test only, never a passed or a skipped one', () => {
    const report = junit(`<testsuite>
      ${failure('fails', '<failure message="boom" type="AssertionError">boom</failure>')}
      ${failure('skips', '<skipped message="later" type="AssertionError"/>')}
      <testcase name="passes"/>
    </testsuite>`);
    assert.deepEqual(marks(report), [
      ['fails', true],
      ['skips', false],
      ['passes', false],
    ]);
  });
});
