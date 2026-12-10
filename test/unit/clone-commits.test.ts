// Which words of an issue's text are commits of the target repository's clone: the git calls the
// reader builds and the answers it reads, through a fake `Git` that records each call; no process.

import assert from 'node:assert/strict';
import { devNull } from 'node:os';
import { describe, it } from 'node:test';
import { cloneCommits } from '../../src/workspace/clone-commits.ts';
import type { Git, GitOptions, GitResult } from '../../src/workspace/git.ts';

const clone = '/work/clones/acme-app';
const commit = 'a'.repeat(40);
const blob = 'b'.repeat(40);
const missing = 'e'.repeat(40);

const recordingGit = (answer: (options: GitOptions | undefined) => GitResult) => {
  const calls: { cwd: string; args: readonly string[]; options: GitOptions | undefined }[] = [];
  const git: Git = async (cwd, args, options) => {
    calls.push({ cwd, args, options });
    return answer(options);
  };
  return { git, calls };
};
const ok = (stdout: string): GitResult => ({ code: 0, stdout, stderr: '' });

describe('cloneCommits', () => {
  it('asks git in the clone which words are commits, the words alone on its input, and keeps those it names commits', async () => {
    const { git, calls } = recordingGit(() =>
      ok(`${commit} commit\n${blob} blob\n${missing} missing\n`),
    );
    const known = await cloneCommits(git, clone)([commit, blob, missing]);
    assert.deepStrictEqual([...known], [commit]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.cwd, clone);
    assert.deepStrictEqual(calls[0]?.args.slice(-2), [
      'cat-file',
      '--batch-check=%(objectname) %(objecttype)',
    ]);
    assert.equal(calls[0]?.options?.stdin, `${commit}\n${blob}\n${missing}\n`);
  });

  it('writes each word it keeps in lower case, as asked in either', async () => {
    const { git } = recordingGit(() => ok(`${commit} commit\n`));
    const known = await cloneCommits(git, clone)([commit.toUpperCase()]);
    assert.deepStrictEqual([...known], [commit]);
  });

  it('reads the objects as committed: no replace ref, graft or shallow file of the clone, and no fetch of a missing object', async () => {
    const { git, calls } = recordingGit(() => ok(`${commit} commit\n`));
    await cloneCommits(git, clone)([commit]);
    assert.deepStrictEqual(calls[0]?.options?.env, {
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_GRAFT_FILE: devNull,
      GIT_SHALLOW_FILE: devNull,
      GIT_NO_LAZY_FETCH: '1',
    });
  });

  it('starts no git for no word', async () => {
    const { git, calls } = recordingGit(() => ok(''));
    const known = await cloneCommits(git, clone)([]);
    assert.deepStrictEqual([...known], []);
    assert.deepStrictEqual(calls, []);
  });

  it('fails with git, when git fails', async () => {
    const { git } = recordingGit(() => ({
      code: 128,
      stdout: '',
      stderr: 'fatal: not a git repository\n',
    }));
    await assert.rejects(
      cloneCommits(git, clone)([commit]),
      /git cat-file failed: fatal: not a git repository/,
    );
  });

  it('passes on the signal it was given', async () => {
    const { git, calls } = recordingGit(() => ok(`${commit} commit\n`));
    const controller = new AbortController();
    await cloneCommits(git, clone)([commit], controller.signal);
    assert.equal(calls[0]?.options?.signal, controller.signal);
  });
});
