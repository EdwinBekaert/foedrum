// readLoadable on a fake git: which test files a run of the named ones can load.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readLoadable } from '../../src/checks/step-commits.ts';
import { failed, fakeGit, ok } from '../helpers/attempt-worktrees.ts';

const commit = 'a'.repeat(40);
const signal = new AbortController().signal;
const isTest = (path: string): boolean => path.startsWith('tests/');

describe('readLoadable', () => {
  it('says why the files at the commit cannot be listed', async () => {
    const { git } = fakeGit(() => failed('fatal: bad tree\n'));
    assert.deepStrictEqual(await readLoadable(git, '/clone', commit, [], isTest, signal), {
      why: `the files at ${commit} cannot be read: fatal: bad tree`,
    });
  });

  it('reads the named files and the code files no name marks as a test, and no other', async () => {
    const listed = [
      'src/test_source.py',
      'tests/test_far.py',
      'tests/add.test.json',
      'tests/test_add.py',
      'tests/data.bin',
      'tests/shared.py',
    ];
    const { git, calls } = fakeGit((_cwd, args) =>
      ok(args[0] === 'ls-tree' ? listed.join('\0') : ''),
    );
    await readLoadable(git, '/clone', commit, ['tests/test_add.py'], isTest, signal);
    assert.deepEqual(
      calls.flatMap((args) => (args.includes('cat-file') ? [args.at(-1)] : [])),
      [`${commit}:tests/test_add.py`, `${commit}:tests/shared.py`],
    );
  });

  it('reads a named file the commit does not hold as empty', async () => {
    const { git } = fakeGit((_cwd, args) =>
      args[0] === 'ls-tree' ? ok('tests/test_far.py\0') : failed('fatal: path does not exist\n'),
    );
    const read = await readLoadable(git, '/clone', commit, ['tests/test_gone.py'], isTest, signal);
    assert.ok('loads' in read);
    assert.equal(read.loads('tests/test_far.py'), false);
  });
});
