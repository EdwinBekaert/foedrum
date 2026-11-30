// The test files a mutant's run names go on one command line (ADR 0489): a name that a test runner
// would read as an option is no file name.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { listable, testFilesLine } from '../../src/checks/gravity.ts';

describe('a test file name with a leading dash (ADR 0489)', () => {
  it('is not listable, though a dash inside a name is', () => {
    for (const path of ['-r', '-r.test.ts', '--require=x.js']) {
      assert.equal(listable(path), false, path);
    }
    for (const path of ['test/-r.test.ts', 'test/a-b.test.ts', 'a-.test.ts']) {
      assert.equal(listable(path), true, path);
    }
  });

  it('never reaches a test line, which names it in its refusal', () => {
    assert.throws(
      () => testFilesLine('node --test {files}', 'linux', ['test/a.test.ts', '-r.test.ts']),
      (error: Error) =>
        error.message.includes(JSON.stringify('-r.test.ts')) &&
        /cannot be listed/.test(error.message),
    );
    assert.equal(
      testFilesLine('node --test {files}', 'linux', ['test/-r.test.ts']),
      'node --test test/-r.test.ts',
    );
  });
});
