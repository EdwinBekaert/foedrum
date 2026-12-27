// A survivor round with `testFiles` and no merge, whose search of the unchanged test files needs a
// file the run can load that git cannot read. On fakes; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { proveSurvivorRound } from '../helpers/later-round-proof.ts';
import {
  fileText,
  junitMap,
  junitTests,
  newFile,
  testcase,
  testsuite,
} from '../helpers/later-round-reports.ts';

describe('a round with testFiles whose loadable files cannot be read for the search', () => {
  it('blocks on the environment, naming the file it cannot read', async () => {
    const first = ['def test_zero():', '    assert add(0, 0) == 0'];
    // No line declares the test by its name, so the files the round left alone are searched.
    const written = ['def check():', '    pass', "globals()['test_' + 'far'] = check"];
    const end = await proveSurvivorRound({
      from: 'implement',
      first: newFile('tests/test_add.py', first),
      round: newFile('tests/test_new.py', written),
      files: {
        'tests/test_add.py': { before: fileText(first), after: fileText(first) },
        'tests/test_new.py': { after: fileText(written) },
        // Listed, and held by no commit.
        'tests/shared.py': {} as { after: string },
      },
      listed: ['src/add.mjs', 'tests/test_add.py', 'tests/test_new.py', 'tests/shared.py'],
      atBase: ['src/add.mjs'],
      testFiles: 'pytest {files}',
      map: junitMap({ name: 'api', tests: ['tests/**'] }),
      onCode: junitTests(
        testsuite('pytest', testcase({ classname: 'tests.test_new', name: 'test_far' })),
      ),
    });
    assert.ok(end.ending.kind === 'blocked', JSON.stringify(end.ending));
    assert.match(end.ending.summary, /^tests\/shared\.py at b{40} cannot be read: /);
  });
});
