// A survivor round that adds a test beside an older one of its name in another group: the two stay
// apart among the round's added, failing and killing tests. Through createMappedProof on fakes; no
// process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { ReportedTest } from '../../src/formats/test-report.ts';
import {
  addSurvivor,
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
  noKill,
  tapTests,
  testcase,
  testsuite,
} from '../helpers/later-round-reports.ts';

/** A report of the older test and the new one: which fail, run under `root`. */
type Report = (root: string, fails: { older: boolean; added: boolean }) => ReportedTest[];

interface Format {
  path: string;
  lines: readonly string[];
  added: readonly string[];
  report: Report;
}

const addition = [
  "describe('addition', () => {",
  "  it('works', () => {",
  '    assert.equal(add(1, 2), 3);',
  '  });',
  '});',
];
const clamping = [
  "describe('clamping', () => {",
  "  it('works', () => {",
  '    assert.equal(clamp(0), 1);',
  '  });',
  '});',
];

const tap: Format = {
  path: testFile,
  lines: addition,
  added: clamping,
  report: (root, fails) => {
    const file = join(root, testFile);
    const group = (name: string, line: number, failing: boolean) => ({
      name,
      of: [{ name: 'works', ...(failing ? { failsAt: { file, line } } : {}) }],
    });
    return tapTests(group('addition', 2, fails.older), group('clamping', 7, fails.added));
  },
};

const nested: Format = {
  path: testFile,
  lines: addition,
  added: clamping,
  report: (root, fails) => {
    const file = join(root, testFile);
    const group = (name: string, failing: boolean) =>
      testsuite(
        name,
        testcase({
          name: 'works',
          file,
          ...(failing ? { failure: { message: 'boom', type: 'AssertionError' } } : {}),
        }),
      );
    return junitTests(
      testsuite(testFile, group('addition', fails.older), group('clamping', fails.added)),
    );
  },
};

const flat: Format = {
  path: 'tests/test_add.py',
  lines: ['class TestAdd:', '    def test_zero(self):', '        assert add(0, 0) == 0'],
  added: ['', 'class TestClamp:', '    def test_zero(self):', '        assert clamp(0) == 1'],
  report: (_root, fails) => {
    const test = (group: string, failing: boolean) =>
      testcase({
        classname: `tests.test_add.${group}`,
        name: 'test_zero',
        ...(failing ? { failure: { message: 'assert 0 == 1' } } : {}),
      });
    return junitTests(
      testsuite('pytest', test('TestAdd', fails.older), test('TestClamp', fails.added)),
    );
  },
};

/**
 * The red proof of a survivor round that adds a test beside an older one of its name. The survivor
 * fails the older one; the new one fails on the round's code when `failsOnCode`.
 */
const prove = ({ path, lines, added, report }: Format, failsOnCode: boolean) => {
  const { round, after } = appended(path, lines, added);
  return proveSurvivorRound({
    first: newFile(path, lines),
    round,
    files: { [path]: { before: fileText(lines), after } },
    listed: ['src/add.mjs', path],
    ...(path === testFile ? {} : { map: junitMap({ name: 'api', tests: ['tests/**'] }) }),
    onCode: report(worktreePath, { older: false, added: failsOnCode }),
    mutated: ({ path: tree }) => ran(report(tree, { older: true, added: failsOnCode })),
  });
};

const formats: [name: string, format: Format][] = [
  ['a TAP report with nested subtests', tap],
  ['a JUnit report with nested testsuite elements', nested],
  ['a flat JUnit report, told apart by classname alone', flat],
];

describe('a new test beside an older one of its name in another group', () => {
  for (const [name, format] of formats) {
    it(`takes no kill of the older test for the new one, in ${name}`, async () => {
      const end = await prove(format, false);
      assert.deepEqual(end.ending, noKill);
    });

    it(`counts the older test's kill while the new one fails on the code, in ${name}`, async () => {
      const end = await prove(format, true);
      assert.deepEqual(end.ending, { kind: 'succeeded', output: null });
      assert.equal(end.survivorsLeft, undefined, `${addSurvivor.file} is killed`);
    });
  }
});
