// The near misses of the own-assertion mark: what only looks like a failed assertion's start or
// type, and node's print of a failure that has no cause or no message.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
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
});
