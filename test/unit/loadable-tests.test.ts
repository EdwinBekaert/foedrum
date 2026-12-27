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

  /** What a run of `named` can load, where git lists `files` and holds each one's text. */
  const loadableIn = async (files: Readonly<Record<string, string>>, named: string) => {
    const { git } = fakeGit((_cwd, args) => {
      if (args[0] === 'ls-tree') return ok(Object.keys(files).join('\0'));
      const spec = args.at(-1) ?? '';
      return ok(files[spec.slice(spec.indexOf(':') + 1)] ?? '');
    });
    const read = await readLoadable(git, '/clone', commit, [named], isTest, signal);
    assert.ok('loads' in read);
    return read.loads;
  };

  it('takes no mention in a code file outside the test area for a load', async () => {
    const loads = await loadableIn(
      { 'src/add.py': 'see test_far\n', 'tests/test_far.py': '', 'tests/test_add.py': '' },
      'tests/test_add.py',
    );
    assert.equal(loads('tests/test_add.py'), true);
    assert.equal(loads('tests/test_far.py'), false);
  });

  it('loads a test file that a shared .cfc file with no test-like name mentions', async () => {
    const loads = await loadableIn(
      {
        'tests/BaseSpec.cfc': 'component {}\n',
        'tests/NewSpec.cfc': 'component extends="Shared" {}\n',
        'tests/Shared.cfc': 'component extends="BaseSpec" {}\n',
      },
      'tests/NewSpec.cfc',
    );
    assert.equal(loads('tests/BaseSpec.cfc'), true);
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
