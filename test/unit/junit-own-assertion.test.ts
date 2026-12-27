// The near misses of the own-assertion mark: what only looks like a failed assertion's start or
// type, and node's print of a failure that has no cause or no message. And the mark as the reports
// recorded from xunit and vitest get it.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parseJunit } from '../../src/formats/junit.ts';
import type { ReportedTest } from '../../src/formats/test-report.ts';
import { junitTests, testsuite } from '../helpers/later-round-reports.ts';

const marked = (...failures: string[]): boolean[] =>
  junitTests(
    testsuite('s', ...failures.map((failure) => `<testcase name="x">${failure}</testcase>`)),
  ).map((test: ReportedTest) => test.ownAssertion === true);

describe('the own-assertion mark of a JUnit failure', () => {
  it('is not given to a message or a type that only starts like an assertion', () => {
    assert.deepEqual(
      marked(
        '<failure message="AssertionErrorHelper: broke"/>',
        '<failure message="Assert.() Failure"/>',
        '<failure message="Assert.Equal() Fails"/>',
        '<failure message="assert 1" type="Xunit.SdkExtras.Broken"/>',
        '<failure/>',
        '<failure message="assert 1" type="Xunit.Sdk.XunitException"/>',
      ),
      [false, false, false, false, false, true],
    );
  });

  it('is not given when an element after the first failure shows no assertion', () => {
    const asserted = '<failure message="assert 1"/>';
    assert.deepEqual(
      marked(
        `${asserted}${asserted}`,
        `${asserted}<failure message="boom"/>`,
        `${asserted}<error message="boom"/>`,
      ),
      [true, false, false],
    );
  });

  it("is not given to node's failure that prints no cause, or no property of it", () => {
    const code = "    code: 'ERR_ASSERTION',";
    const node = (body: string[]) => `<failure type="testCodeFailure">${body.join('\n')}</failure>`;
    assert.deepEqual(
      marked(
        node(['[Error: x] {', '      at y {', code, '}']),
        node(['[Error: x] {', '  cause: AssertionError [ERR_ASSERTION]: x', code, '  }']),
        node(['[Error: x] {', '  cause: AssertionError: x', '      at y {', code, '  }', '}']),
      ),
      [false, false, true],
    );
  });

  it("takes no line of a thrown Error's message for a property of the error, in node's report", () => {
    const parsed = parseJunit(readFileSync('test/fixtures/node-test-junit/posing.xml', 'utf8'));
    assert.ok(parsed.readable);
    assert.deepEqual(
      parsed.report.tests.map(({ name, ownAssertion }) => [name, ownAssertion === true]),
      [
        ['throws an error whose message poses as the assertion code', false],
        ['fails an assert with the posing message', true],
      ],
    );
  });

  /** The mark of the testcase `name` in node's report of the messages that pose as a `cause:`. */
  const markOfCauseLines = (name: string): boolean => {
    const parsed = parseJunit(
      readFileSync('test/fixtures/node-test-junit/cause-lines.xml', 'utf8'),
    );
    assert.ok(parsed.readable);
    const test = parsed.report.tests.find((each) => each.name === name);
    assert.ok(test, name);
    return test.ownAssertion === true;
  };

  it("takes no `cause:` line of a thrown Error's message for the cause node prints", () => {
    assert.equal(
      markOfCauseLines('throws an error whose message poses as a cause with the assertion code'),
      false,
    );
  });

  it('is given for an assertion code printed as the last property, with no comma', () => {
    assert.equal(
      markOfCauseLines('throws an error whose assertion code is the last property printed'),
      true,
    );
  });

  it("skips the blank lines a message starts with, which node's message attribute drops", () => {
    const parsed = parseJunit(
      readFileSync('test/fixtures/node-test-junit/blank-lines.xml', 'utf8'),
    );
    assert.ok(parsed.readable);
    assert.deepEqual(
      parsed.report.tests.map(({ name, ownAssertion }) => [name, ownAssertion === true]),
      [['throws an error whose message starts with blank lines', false]],
    );
  });

  /** Each test of the report recorded at `path`: its name, its result and whether it is marked. */
  const recordedMarks = (path: string): [string, string, boolean][] => {
    assert.ok(existsSync(path), `no recorded report at ${path}`);
    const parsed = parseJunit(readFileSync(path, 'utf8'));
    assert.ok(parsed.readable);
    return parsed.report.tests.map(({ name, result, ownAssertion }) => [
      name,
      result,
      ownAssertion === true,
    ]);
  };

  it('a recorded xunit report tells a failed assert from a thrown exception', () => {
    assert.deepEqual(recordedMarks('test/fixtures/xunit-junit/report.xml'), [
      ['CalcTests.Adds', 'passed', false],
      ['CalcTests.FailedAssert', 'failed', true],
      ['CalcTests.ThrownException', 'failed', false],
    ]);
  });

  it('a recorded vitest report tells a failed assert from a thrown exception', () => {
    assert.deepEqual(recordedMarks('test/fixtures/vitest-junit/report.xml'), [
      ['adds', 'passed', false],
      ['failed assert', 'failed', true],
      ['thrown exception', 'failed', false],
    ]);
  });
});

describe("the own-assertion mark of an xunit assert's own message", () => {
  // The other reports here are this recording with some of its text changed.
  const recorded = (): string => readFileSync('test/fixtures/xunit-junit/own-message.xml', 'utf8');
  const why = 'type="failure" message="why"';
  const boom = 'message="System.InvalidOperationException : boom"';

  const parsedTests = (text: string): readonly ReportedTest[] => {
    const parsed = parseJunit(text);
    assert.ok(parsed.readable, parsed.readable ? '' : parsed.reason);
    return parsed.report.tests;
  };

  /** The marks, in the recording's order: Fail, False, the thrown exception, True. */
  const marksOf = (text: string): boolean[] =>
    parsedTests(text).map((test) => test.ownAssertion === true);

  /** The recording with these messages in place of those of its three asserts. */
  const assertsSaying = (...messages: [string, string, string]): string => {
    let at = 0;
    return recorded().replaceAll(why, () => `type="failure" message="${messages[at++]}"`);
  };

  /** The recording with no line of xUnit's: the logger's own heading and the failures stay. */
  const withoutXunit = (): string => {
    const text = recorded()
      .replace(/<system-err>[^<]*<\/system-err>/, '')
      .replace(/^\[xUnit\.net .*\n/gm, '');
    assert.doesNotMatch(text, /xUnit\.net/);
    assert.match(text, /Test Framework Informational Messages:/);
    return text;
  };

  // No type marks them as assertions, so the load-error search still reads their text.
  it('is given to a recorded Assert.True, False and Fail, never to the thrown exception', () => {
    assert.deepEqual(
      parsedTests(recorded()).map(({ name, result, ownAssertion, assertion }) => [
        name,
        result,
        ownAssertion === true,
        assertion === true,
      ]),
      [
        ['CalcTests.FailWithMessage', 'failed', true, false],
        ['CalcTests.FalseWithMessage', 'failed', true, false],
        ['CalcTests.ThrownException', 'failed', false, false],
        ['CalcTests.TrueWithMessage', 'failed', true, false],
      ],
    );
  });

  it("is given to a message of several words, one with a colon and older xunit's lines", () => {
    const text = assertsSaying(
      'the sum is wrong',
      'expected: 3',
      'why&#xA;Expected: True&#xA;Actual:   False',
    );
    assert.deepEqual(marksOf(text), [true, true, false, true]);
  });

  it('is given to a failure whose message is empty or missing', () => {
    const empty = 'type="failure" message=""';
    const text = assertsSaying('', '', '').replace(empty, 'type="failure"');
    assert.equal(text.split(empty).length, 3);
    assert.deepEqual(marksOf(text), [true, true, false, true]);
  });

  it('is not given to an exception with no namespace, a nested one or a generic one', () => {
    const generic = 'Calc.Refused`1[[System.Int32, System.Private.CoreLib]] : boom';
    const text = assertsSaying('why', 'Boom : boom', generic).replace(
      boom,
      'message="CalcTests+Boom : boom"',
    );
    assert.deepEqual(marksOf(text), [true, false, false, false]);
  });

  it("is not given to free text in a report with no line of xUnit's", () => {
    assert.deepEqual(marksOf(withoutXunit()), [false, false, false, false]);
  });

  it("is not given where only a test's own output and failure quote xUnit's adapter", () => {
    const quoted =
      '[xUnit.net 00:00:00.00] xUnit.net VSTest Adapter v2.8.2+699d445a1a (64-bit .NET 9.0.23)';
    const text = withoutXunit().replace(
      '</failure>',
      `\n${quoted}</failure><system-out>\nTest Framework Informational Messages:\n${quoted}\n</system-out>`,
    );
    assert.equal(text.split(quoted).length, 3);
    assert.deepEqual(marksOf(text), [false, false, false, false]);
  });

  it('is not given to an <error> of an xunit report', () => {
    const text = recorded().replace(
      /<failure( type="failure" message="why">[^<]*)<\/failure>/g,
      '<error$1</error>',
    );
    assert.equal(text.split('<error ').length, 4);
    assert.deepEqual(marksOf(text), [false, false, false, false]);
  });

  it('is not given to free text in an xunit report under the type of an exception', () => {
    const typed = 'type="System.InvalidOperationException" message="why"';
    const text = recorded().replaceAll(why, typed);
    assert.equal(text.split(typed).length, 4);
    assert.deepEqual(marksOf(text), [false, false, false, false]);
  });
});
