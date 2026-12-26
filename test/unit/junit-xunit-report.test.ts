// Which suite of a JUnit report is taken for xUnit's, where a bare failure message is a failed
// assert, on the recording with some of its text changed.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { parseJunit } from '../../src/formats/junit.ts';

const recorded = (): string => readFileSync('test/fixtures/xunit-junit/own-message.xml', 'utf8');

/** The marks, in the recording's order: Fail, False, the thrown exception, True, then any added. */
const marksOf = (text: string): boolean[] => {
  const parsed = parseJunit(text);
  assert.ok(parsed.readable, parsed.readable ? '' : parsed.reason);
  return parsed.report.tests.map((test) => test.ownAssertion === true);
};

describe("which suite of a JUnit report is xUnit's", () => {
  it("takes only the adapter's own line, from its start and with its time", () => {
    const adapter = /^\[xUnit\.net 00:00:00\.00\] xUnit\.net VSTest Adapter .*$/m;
    assert.match(recorded(), adapter);
    assert.deepEqual(marksOf(recorded()), [true, true, false, true]);
    for (const line of [
      'log: [xUnit.net 00:00:00.00] xUnit.net VSTest Adapter v2.8.2',
      '[xUnit.net later] xUnit.net VSTest Adapter v2.8.2',
      '[xUnit.net ] xUnit.net VSTest Adapter v2.8.2',
      '[xUnit.net 00:00:00.00] xUnit.net VSTest Adapters',
      '',
    ]) {
      assert.deepEqual(
        marksOf(recorded().replace(adapter, line)),
        [false, false, false, false],
        line,
      );
    }
  });

  it('gives no mark in another suite of the same report', () => {
    const other =
      '<testsuite name="Other.dll"><testcase name="x"><failure type="failure" message="why"/></testcase></testsuite>';
    const text = recorded().replace('</testsuites>', `${other}</testsuites>`);
    assert.deepEqual(marksOf(text), [true, true, false, true, false]);
  });

  it('gives no mark to a message that names a wrapped exception on a later line', () => {
    const wrapped =
      'Class fixture type Db threw in its constructor&#xA;---- System.InvalidOperationException : boom';
    const text = recorded().replace('message="why"', `message="${wrapped}"`);
    assert.deepEqual(marksOf(text), [false, true, false, true]);
  });
});
