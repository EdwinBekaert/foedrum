// A learning worktree's commit when git cannot tell whether anything is staged (#1906): neither a
// clean tree (exit 0) nor a changed one (exit 1), so the commit stops instead of taking it for
// either. A fake git answers; no process starts.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { ownRemote } from '../../src/workspace/attempt-worktrees.ts';
import type { Git } from '../../src/workspace/git.ts';
import { openLearningWorktrees } from '../../src/workspace/learning-worktrees-git.ts';
import { suiteFolders } from '../helpers/attempt-worktrees.ts';
import { callsOf, learningGit } from '../helpers/learning-git.ts';

const BRANCH = 'foedrum/audits/stocktake';

describe('openLearningWorktrees commit when git cannot read the index', () => {
  const nextFolder = suiteFolders('learning-worktrees-commit-fault');
  let workRoot: string;
  beforeEach(() => {
    workRoot = nextFolder();
  });

  it('stops with the words git gave, and makes no commit', async () => {
    const made = learningGit();
    const git: Git = async (cwd, args, options) =>
      args[0] === 'diff'
        ? { code: 128, stdout: '', stderr: 'fatal: unable to read the index\n' }
        : made.git(cwd, args, options);
    const worktrees = openLearningWorktrees({
      git,
      workRoot,
      repo: 'acme/web',
      clone: join(workRoot, 'acme.web', 'clone.git'),
      own: ownRemote(workRoot, 'acme/web'),
      base: 'origin/main',
    });
    const path = await worktrees.open(BRANCH);
    await assert.rejects(
      worktrees.commit(path, 'Write the findings'),
      /git diff failed: fatal: unable to read the index/,
    );
    assert.deepStrictEqual(callsOf(made.calls, 'commit'), []);
  });
});
