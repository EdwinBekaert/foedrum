import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { openAttemptWorktrees } from '../../src/workspace/attempt-worktrees-git.ts';
import type { Git } from '../../src/workspace/git.ts';
import {
  attempt,
  BASE,
  catFileAnswer,
  failed,
  fakeGit,
  ok,
  porcelain,
  suiteFolders,
} from '../helpers/attempt-worktrees.ts';

describe('fromCommit asks the clone for the commit', () => {
  const nextFolder = suiteFolders('attempt-worktrees-from-commit');
  let clone: string;
  let workRoot: string;

  beforeEach(() => {
    const dir = nextFolder();
    clone = join(dir, 'clone');
    workRoot = join(dir, 'work');
    mkdirSync(join(clone, '.git', 'worktrees'), { recursive: true });
  });

  const open = (git: Git) =>
    openAttemptWorktrees({
      git,
      workRoot,
      repo: 'acme/app',
      clone,
      own: { url: 'https://github.com/acme/app.git', root: join(workRoot, 'git'), id: () => 'f1' },
    });

  const isCatFile = (call: readonly string[]) => call[1] === 'cat-file';

  it('looks with no lazy fetch, before and after the fetch, so a partial clone brings nothing by itself', async () => {
    let has = false;
    const { calls, options, git } = fakeGit((_cwd, args) => {
      if (args[0] === 'fetch') {
        has = true;
        return ok();
      }
      if (args[0] === 'cat-file') return catFileAnswer(args, has);
      if (args[0] === 'rev-parse') return failed('');
      if (args[0] === 'worktree' && args[1] === 'list')
        return ok(porcelain([{ path: clone, branch: 'main' }]));
      return undefined;
    });

    await open(git).fromCommit(attempt, BASE);

    const looks = calls.flatMap((call, i) => (isCatFile(call) ? [options[i]] : []));
    assert.equal(looks.length, 2);
    for (const look of looks) assert.equal(look?.env?.GIT_NO_LAZY_FETCH, '1');
  });

  it('looks with cat-file -e of the bare full sha in the clone, before and after the fetch', async () => {
    let has = false;
    const { calls, git } = fakeGit((_cwd, args) => {
      if (args[0] === 'fetch') {
        has = true;
        return ok();
      }
      if (args[0] === 'cat-file') return catFileAnswer(args, has);
      if (args[0] === 'rev-parse') return failed('');
      if (args[0] === 'worktree' && args[1] === 'list')
        return ok(porcelain([{ path: clone, branch: 'main' }]));
      return undefined;
    });

    await open(git).fromCommit(attempt, BASE);

    assert.deepEqual(calls.filter(isCatFile), [
      [clone, 'cat-file', '-e', BASE],
      [clone, 'cat-file', '-e', BASE],
    ]);
  });

  it('throws, not gone, when the look is killed', async () => {
    const { calls, git } = fakeGit((_cwd, args) =>
      args[0] === 'cat-file' ? { code: null, stdout: '', stderr: '' } : undefined,
    );

    await assert.rejects(open(git).fromCommit(attempt, BASE), /cat-file/);
    assert.ok(!calls.some((call) => call.includes('fetch')));
  });

  it('throws, not gone, when the look says the clone is no repository', async () => {
    const { calls, git } = fakeGit((_cwd, args) =>
      args[0] === 'cat-file'
        ? { code: 128, stdout: '', stderr: 'fatal: not a git repository' }
        : undefined,
    );

    await assert.rejects(open(git).fromCommit(attempt, BASE), /not a git repository/);
    assert.ok(!calls.some((call) => call.includes('fetch')));
  });

  it('throws, not gone, when the look after the fetch is killed', async () => {
    let fetched = false;
    const { git } = fakeGit((_cwd, args) => {
      if (args[0] === 'fetch') {
        fetched = true;
        return ok();
      }
      if (args[0] === 'cat-file') {
        return fetched ? { code: null, stdout: '', stderr: '' } : catFileAnswer(args, false);
      }
      return undefined;
    });

    await assert.rejects(open(git).fromCommit(attempt, BASE), /cat-file/);
  });
});
