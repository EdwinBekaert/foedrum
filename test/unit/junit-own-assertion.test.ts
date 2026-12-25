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
