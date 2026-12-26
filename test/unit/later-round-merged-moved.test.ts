// A round that merges the base midway and moves an older test out of a file the merge brought in:
// the test is no older for the name of its new file. Through createMappedProof on fakes; no process
// starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deletion } from '../helpers/deletion-patch.ts';
import { proveSurvivorRound } from '../helpers/later-round-proof.ts';
import {
  appended,
  fileText,
  junitMap,
  junitTests,
  newFile,
  testcase,
  testsuite,
} from '../helpers/later-round-reports.ts';

const zero = ['def test_zero():', '    assert add(0, 0) == 0'];
const far = ['def test_far():', '    assert add(0, 2) == 2'];
const addFile = 'tests/test_add.py';
const farFile = 'tests/test_far.py';
const movedFile = 'tests/test_distance.py';
const commented = appended(addFile, zero, ['# zero']);

describe('a round with testFiles that moves an older test out of a file its midway merge brought', () => {
  it('takes the moved test for no added one in a report with no line numbers', async () => {
    const end = await proveSurvivorRound({
      from: 'implement',
      first: newFile(addFile, zero),
      merge: { before: commented.round, brought: newFile(farFile, far) },
      round: deletion(farFile, far) + newFile(movedFile, far),
      files: {
        [addFile]: { before: fileText(zero), merged: commented.after, after: commented.after },
        [farFile]: { merged: fileText(far), base: fileText(far), after: '' },
        [movedFile]: { after: fileText(far) },
      },
      listed: ['src/add.mjs', addFile, farFile, movedFile],
      atBase: ['src/add.mjs'],
      testFiles: 'pytest {files}',
      map: junitMap({ name: 'api', tests: ['tests/**'] }),
      onCode: junitTests(
        testsuite(
          'pytest',
          testcase({ classname: 'tests.test_add', name: 'test_zero' }),
          testcase({ classname: 'tests.test_distance', name: 'test_far' }),
        ),
      ),
    });
    assert.notEqual(end.ending.kind, 'succeeded', JSON.stringify(end.ending));
  });
});
