// A file that is itself a link is refused when read from the worktree of a learning branch (ADR
// 1881a): the branch is one anyone with write access may change, and git commits links, so a read of
// one would leave the worktree. A fake git holds the remote's branches; no process starts.

import assert from 'node:assert/strict';
import { symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { ownRemote } from '../../src/workspace/attempt-worktrees.ts';
import { openLearningWorktrees } from '../../src/workspace/learning-worktrees-git.ts';
import { suiteFolders } from '../helpers/attempt-worktrees.ts';
import { learningGit } from '../helpers/learning-git.ts';

const BRANCH = 'foedrum/audits/stocktake';

describe('openLearningWorktrees: read of a link (ADR 1881a)', () => {
  const nextFolder = suiteFolders('learning-worktrees-read-link');
  let workRoot: string;
  beforeEach(() => {
    workRoot = nextFolder();
  });

  it('refuses a file that is a link out of the worktree, and reads nothing there', async (t) => {
    const worktrees = openLearningWorktrees({
      git: learningGit({}).git,
      workRoot,
      repo: 'acme/brewery',
      clone: join(workRoot, 'acme.brewery', 'clone.git'),
      own: ownRemote(workRoot, 'acme/brewery'),
      base: 'origin/main',
    });
    const path = await worktrees.open(BRANCH);
    await worktrees.write(path, [{ path: 'acme.web/other.json', text: 'in the branch\n' }]);
    const outside = join(workRoot, 'outside.json');
    writeFileSync(outside, 'not the branch\n');
    try {
      symlinkSync(outside, join(path, 'acme.web', 'findings.json'), 'file');
    } catch {
      // Windows makes a link to a file only with a privilege the test may not have.
      t.skip('cannot make a link to a file here');
      return;
    }
    await assert.rejects(worktrees.read(path, 'acme.web/findings.json'), /through a link/);
    assert.equal(await worktrees.read(path, 'acme.web/other.json'), 'in the branch\n');
  });
});
