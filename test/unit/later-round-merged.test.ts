// A survivor round that merges the base midway: the tests of a file the merge brought in that the
// round did not write are older ones, so their kills prove nothing. Through createMappedProof on
// fakes; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { proveSurvivorRound, ran, testFile } from '../helpers/later-round-proof.ts';
import {
  appended,
  fileText,
  junitMap,
  junitTests,
  newFile,
  noKill,
  provenByKill,
  tapTests,
  testcase,
  testsuite,
} from '../helpers/later-round-reports.ts';

const zero = ['def test_zero():', '    assert add(0, 0) == 0'];
const far = ['def test_far():', '    assert add(0, 2) == 2'];
const addFile = 'tests/test_add.py';
/** The test file the merge brings in. */
const farFile = 'tests/test_far.py';
const commented = appended(addFile, zero, ['# zero']);
const map = junitMap({ name: 'api', tests: ['tests/**'] });

interface Reported {
  name: string;
  file: string;
  line: number;
}

/** pytest's JUnit of `tests`, with each one's line when asked, `failing` failing. */
const pytest = (tests: readonly Reported[], failing?: string, lines = false) =>
  junitTests(
    testsuite(
      'pytest',
      ...tests.map(({ name, file, line }) =>
        testcase({
          classname: file.replace('.py', '').replace('/', '.'),
          name,
          ...(lines ? { file, line: String(line) } : {}),
          ...(failing === name ? { failure: { message: 'assert 0 == 2' } } : {}),
        }),
      ),
    ),
  );

describe('a survivor round that merges the base midway and edits a test file the merge brought', () => {
  const more = appended(farFile, far, ['', 'def test_more():', '    assert add(1, 1) == 2']);
  const tests = [
    { name: 'test_zero', file: addFile, line: 1 },
    { name: 'test_far', file: farFile, line: 1 },
    { name: 'test_more', file: farFile, line: 4 },
  ];

  /** The proof of the round, where the survivor fails `failing` alone. */
  const prove = (failing: string, lines = false) =>
    proveSurvivorRound({
      first: newFile(addFile, zero),
      merge: { before: commented.round, brought: newFile(farFile, far) },
      round: more.round,
      files: {
        [addFile]: { before: fileText(zero), merged: commented.after, after: commented.after },
        [farFile]: { merged: fileText(far), base: fileText(far), after: more.after },
      },
      listed: ['src/add.mjs', addFile, farFile],
      map,
      onCode: pytest(tests, undefined, lines),
      mutated: () => ran(pytest(tests, failing, lines)),
    });

  it('takes an older test of that file for no added one in a report with no line numbers', async () => {
    const end = await prove('test_far');
    assert.deepEqual(end.ending, noKill);
  });

  it('takes an older test of that file for no added one in a report with line numbers', async () => {
    const end = await prove('test_far', true);
    assert.deepEqual(end.ending, noKill);
  });

  it('counts the kill of the test the round wrote into that file, and lists no older one as new', async () => {
    const end = await prove('test_more');
    provenByKill(end.ending, /test_more/);
  });
});

describe('a survivor round that merges the base midway into a test file that was there', () => {
  // The base added `test_far` to the file the first round wrote, and the round adds `test_more`.
  const based = appended(addFile, zero, ['', ...far]);
  const more = appended(
    addFile,
    [...zero, '', ...far],
    ['', 'def test_more():', '    assert add(1, 1) == 2'],
  );
  const tests = [
    { name: 'test_zero', file: addFile, line: 1 },
    { name: 'test_far', file: addFile, line: 4 },
    { name: 'test_more', file: addFile, line: 7 },
  ];

  it('takes a test the merge added to it for no added one in a report with no line numbers', async () => {
    const end = await proveSurvivorRound({
      first: newFile(addFile, zero),
      merge: { before: newFile('tests/conftest.py', ['import pytest']), brought: based.round },
      round: more.round,
      files: {
        [addFile]: { before: fileText(zero), merged: based.after, after: more.after },
        'tests/conftest.py': { merged: 'import pytest\n', after: 'import pytest\n' },
      },
      listed: ['src/add.mjs', addFile, 'tests/conftest.py'],
      map,
      onCode: pytest(tests),
      mutated: () => ran(pytest(tests, 'test_far')),
    });
    assert.deepEqual(end.ending, noKill);
  });
});

describe('a survivor round that merges the base midway and leaves a test file it brought alone', () => {
  const adds = ["test('adds two numbers', () => {", '  assert.equal(add(1, 2), 3);', '});'];
  const floors = ["it('floors', () => {", '  assert.equal(floor(1.5), 1);', '});'];
  const sums = ["it('sums', () => {", '  assert.equal(add(-1, -2), -3);', '});'];
  const floorFile = 'test/floor.test.mjs';
  const sumFile = 'test/sum.test.mjs';

  it("takes a test of that file for no added one on node's TAP", async () => {
    const before = appended(testFile, adds, ['// Sums are tested apart.']);
    const report = (root?: string) =>
      tapTests(
        { name: 'adds two numbers' },
        {
          name: 'floors',
          ...(root === undefined ? {} : { failsAt: { file: join(root, floorFile), line: 1 } }),
        },
        { name: 'sums' },
      );
    const end = await proveSurvivorRound({
      merge: { before: before.round, brought: newFile(floorFile, floors) },
      round: newFile(sumFile, sums),
      files: {
        [testFile]: { before: fileText(adds), merged: before.after, after: before.after },
        [floorFile]: { merged: fileText(floors), base: fileText(floors), after: fileText(floors) },
        [sumFile]: { after: fileText(sums) },
      },
      listed: ['src/add.mjs', testFile, floorFile, sumFile],
      onCode: report(),
      mutated: ({ path }) => ran(report(path)),
    });
    assert.deepEqual(end.ending, noKill);
  });
});

describe('a survivor round that writes a test file before it merges the base and after', () => {
  const written = ['def test_new():', '    assert add(1, 1) == 2'];
  const newTestFile = 'tests/test_new.py';
  const stronger = appended(newTestFile, written, ['    assert add(2, 2) == 4']);
  const tests = [
    { name: 'test_zero', file: addFile, line: 1 },
    { name: 'test_far', file: farFile, line: 1 },
    { name: 'test_new', file: newTestFile, line: 1 },
  ];

  it('counts the kill of its test, which the merge commit already holds', async () => {
    const end = await proveSurvivorRound({
      first: newFile(addFile, zero),
      merge: { before: newFile(newTestFile, written), brought: newFile(farFile, far) },
      round: stronger.round,
      files: {
        [addFile]: { before: fileText(zero), merged: fileText(zero), after: fileText(zero) },
        [farFile]: { merged: fileText(far), base: fileText(far), after: fileText(far) },
        [newTestFile]: { merged: fileText(written), after: stronger.after },
      },
      listed: ['src/add.mjs', addFile, farFile, newTestFile],
      map,
      onCode: pytest(tests),
      mutated: () => ran(pytest(tests, 'test_new')),
    });
    provenByKill(end.ending, /test_new/);
  });
});
