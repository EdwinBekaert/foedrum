// Reading a file back from the worktree of a learning branch (ADR 1881a): the stocktake reads the
// findings file the last stocktake of a repository left on `foedrum/audits/stocktake`, in the worktree
// that branch has, before it writes the next. What is read is the branch's own file, so a path that
// leaves the worktree or runs through a link is refused, as a write of it is. A fake git holds the
// remote's branches and the worktrees; no process starts.

import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { ownRemote } from '../../src/workspace/attempt-worktrees.ts';
import { openLearningWorktrees } from '../../src/workspace/learning-worktrees-git.ts';
import { suiteFolders } from '../helpers/attempt-worktrees.ts';
import { learningGit } from '../helpers/learning-git.ts';

const BRANCH = 'foedrum/audits/stocktake';
const FILE = 'acme.web/findings.json';

describe('openLearningWorktrees: read (ADR 1881a)', () => {
  const nextFolder = suiteFolders('learning-worktrees-read');
  let workRoot: string;
  beforeEach(() => {
    workRoot = nextFolder();
  });

  const opened = async () => {
    const worktrees = openLearningWorktrees({
      git: learningGit({}).git,
      workRoot,
      repo: 'acme/brewery',
      clone: join(workRoot, 'acme.brewery', 'clone.git'),
      own: ownRemote(workRoot, 'acme/brewery'),
      base: 'origin/main',
    });
    return { worktrees, path: await worktrees.open(BRANCH) };
  };

  it('gives the text of a file the worktree holds, as it was written', async () => {
    const { worktrees, path } = await opened();
    await worktrees.write(path, [{ path: FILE, text: '{"findings": []}\n' }]);
    assert.equal(await worktrees.read(path, FILE), '{"findings": []}\n');
  });

  it('gives the file as it stands after a write replaced it, never the first text', async () => {
    const { worktrees, path } = await opened();
    await worktrees.write(path, [{ path: FILE, text: 'first\n' }]);
    await worktrees.write(path, [{ path: FILE, text: 'second\n' }]);
    assert.equal(await worktrees.read(path, FILE), 'second\n');
  });

  it('gives none for a file the worktree does not hold, in a folder it does or does not have', async () => {
    const { worktrees, path } = await opened();
    await worktrees.write(path, [{ path: 'acme.api/findings.json', text: 'x\n' }]);
    assert.equal(await worktrees.read(path, FILE), undefined);
    assert.equal(await worktrees.read(path, 'acme.api/other.json'), undefined);
    assert.equal(await worktrees.read(path, 'no-folder/findings.json'), undefined);
  });

  for (const file of ['../escape.txt', 'acme.web/../../escape.txt', '.git/config']) {
    it(`refuses ${JSON.stringify(file)}, which leaves the worktree or reaches git's own files`, async () => {
      const { worktrees, path } = await opened();
      writeFileSync(join(path, '..', 'escape.txt'), 'outside\n');
      await assert.rejects(worktrees.read(path, file), /leaves the worktree/);
    });
  }

  it('refuses a file below a folder that is a link out of the worktree, and reads nothing there', async () => {
    const { worktrees, path } = await opened();
    const outside = join(workRoot, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'findings.json'), 'not the branch\n');
    // A junction needs no privilege on Windows, where a symbolic link does.
    symlinkSync(outside, join(path, 'acme.web'), 'junction');
    await assert.rejects(worktrees.read(path, FILE), /through a link/);
  });
});
