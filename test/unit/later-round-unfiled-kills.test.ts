// A survivor round proven by new tests of which the report places one in no file. Through
// createMappedProof on fakes; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { proveSurvivorRound, ran, testFile } from '../helpers/later-round-proof.ts';
import {
  appended,
  fileText,
  junitTests,
  newFile,
  testcase,
  testsuite,
} from '../helpers/later-round-reports.ts';

const lines = ["test('adds two numbers', () => {", '  assert.equal(add(1, 2), 3);', '});'];
const added = [
  "test('adds negatives', () => {",
  '  assert.equal(add(-1, -2), -3);',
  '});',
  "test('adds zero', () => {",
  '  assert.equal(add(0, 0), 0);',
  '});',
];

/** JUnit where `adds zero` alone names its file, and both new tests fail on the survivor. */
const report = (survivorRun: boolean) => {
  const failure = survivorRun ? { failure: { message: 'boom', type: 'AssertionError' } } : {};
  return junitTests(
    testsuite(
      'addition',
      testcase({ classname: 'test', name: 'adds two numbers' }),
      testcase({ classname: 'test', name: 'adds negatives', ...failure }),
      testcase({ classname: 'test', name: 'adds zero', file: testFile, ...failure }),
    ),
  );
};

describe('a survivor round with a new test the report places in no file', () => {
  it('is proven by its kill, beside the kill of a test the report does place', async () => {
    const { round, after } = appended(testFile, lines, added);
    const end = await proveSurvivorRound({
      first: newFile(testFile, lines),
      round,
      files: { [testFile]: { before: fileText(lines), after } },
      onCode: report(false),
      mutated: () => ran(report(true)),
    });
    assert.deepEqual(end.ending, {
      kind: 'succeeded',
      output: { shownBy: ['adds negatives', 'adds zero'] },
    });
  });
});
