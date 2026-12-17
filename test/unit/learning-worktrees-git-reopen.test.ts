// What a learning worktree does when its branch is opened again, or written below a link (#1906):
// every open builds the branch again from what the remote holds, and a write makes no folder out of
// the worktree before it refuses. A fake git holds the remote; no process starts.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { ownRemote } from '../../src/workspace/attempt-worktrees.ts';
import { openLearningWorktrees } from '../../src/workspace/learning-worktrees-git.ts';
import { suiteFolders } from '../helpers/attempt-worktrees.ts';
import { callsOf, learningGit, MAIN } from '../helpers/learning-git.ts';

const BRANCH = 'foedrum/audits/stocktake';
const MOVED = 'c'.repeat(40);

describe('openLearningWorktrees, opened again and written below a link', () => {
  const nextFolder = suiteFolders('learning-worktrees-reopen');
  let workRoot: string;
  beforeEach(() => {
    workRoot = nextFolder();
  });

  const opener = () => {
    const made = learningGit();
    const worktrees = openLearningWorktrees({
      git: made.git,
      workRoot,
      repo: 'acme/web',
      clone: join(workRoot, 'acme.web', 'clone.git'),
      own: ownRemote(workRoot, 'acme/web'),
      base: 'origin/main',
    });
    return { ...made, worktrees };
  };

  it('builds a branch again at the tip the remote holds now, in the same folder, when it is opened after its first open ended', async () => {
    const { worktrees, remote, added, calls } = opener();
    const first = await worktrees.open(BRANCH);
    assert.equal(added.get(first)?.at, MAIN);
    // Whatever the first open's worktree holds, a commit a refused push left included, goes.
    writeFileSync(join(first, 'left-over.txt'), 'x\n');
    remote[BRANCH] = MOVED;
    const second = await worktrees.open(BRANCH);
    assert.equal(second, first);
    assert.equal(added.get(second)?.at, MOVED);
    assert.equal(existsSync(join(second, 'left-over.txt')), false);
    assert.equal(callsOf(calls, 'fetch').length, 2);
  });

  describe('write', () => {
    it('makes no folder out of the worktree below a folder that is a link out of it, and refuses the file', async () => {
      const { worktrees } = opener();
      const path = await worktrees.open(BRANCH);
      const outside = join(workRoot, 'outside');
      mkdirSync(outside);
      // A junction needs no privilege on Windows, where a symbolic link does.
      symlinkSync(outside, join(path, 'house-yeast'), 'junction');
      await assert.rejects(
        worktrees.write(path, [{ path: 'house-yeast/a/b/rule.md', text: 'x\n' }]),
        /through a link/,
      );
      assert.deepStrictEqual(readdirSync(outside), []);
    });

    it('refuses a file whose folder passes through a file, with the system error', async () => {
      const { worktrees } = opener();
      const path = await worktrees.open(BRANCH);
      writeFileSync(join(path, 'held.md'), 'x\n');
      await assert.rejects(
        worktrees.write(path, [{ path: 'held.md/a/rule.md', text: 'x\n' }]),
        /ENOTDIR|EEXIST/,
      );
    });
  });
});
