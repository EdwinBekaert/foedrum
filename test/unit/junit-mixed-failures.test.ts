// A JUnit testcase with several failure elements is an assertion only when every one of them is
// (ADR 0535): one that is no assertion keeps its text in the red proof's load-error search.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseJunit } from '../../src/formats/junit.ts';

const asserted = (...elements: string[]): boolean | undefined => {
  const parsed = parseJunit(
    `<testsuite><testcase name="t">${elements.join('')}</testcase></testsuite>`,
  );
  assert.ok(parsed.readable, parsed.readable ? '' : parsed.reason);
  return parsed.report.tests[0]?.assertion;
};

const assertion = '<failure message="boom" type="AssertionError">boom</failure>';

describe('parseJunit marks a testcase with several failure elements', () => {
  it('as an assertion when every one is typed as one', () => {
    assert.equal(asserted(assertion, assertion), true);
  });

  it('not when one of them is a <failure> of another type', () => {
    assert.equal(
      asserted(assertion, '<failure message="boom" type="ImportError">boom</failure>'),
      undefined,
    );
  });

  it('not when one of them is an <error>', () => {
    assert.equal(
      asserted(assertion, '<error message="boom" type="AssertionError">boom</error>'),
      undefined,
    );
  });
});
