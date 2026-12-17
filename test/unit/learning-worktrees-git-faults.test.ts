// What the learning worktrees do when something is in the way (#1906): a base git cannot read, a
// failed open, a folder an earlier run left, and a link in the repository that leads out of the
// worktree. A fake git holds the remote; no process starts.

import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { ownRemote } from '../../src/workspace/attempt-worktrees.ts';
import type { Git } from '../../src/workspace/git.ts';
import { openLearningWorktrees } from '../../src/workspace/learning-worktrees-git.ts';
import { failed, suiteFolders } from '../helpers/attempt-worktrees.ts';
import { callsOf, learningGit } from '../helpers/learning-git.ts';

const BRANCH = 'foedrum/audits/stocktake';

describe('openLearningWorktrees in the way of something', () => {
  const nextFolder = suiteFolders('learning-worktrees-faults');
  let workRoot: string;
  beforeEach(() => {
    workRoot = nextFolder();
  });

  const opener = (git: Git, base = 'origin/main') =>
    openLearningWorktrees({
      git,
      workRoot,
      repo: 'acme/web',
      clone: join(workRoot, 'acme.web', 'clone.git'),
      own: ownRemote(workRoot, 'acme/web'),
      base,
    });

  it('refuses a base the clone has no commit of, and adds no worktree', async () => {
    const { git, calls } = learningGit();
    await assert.rejects(
      opener(git, 'origin/gone').open(BRANCH),
      /The base origin\/gone is no commit/,
    );
    assert.deepStrictEqual(callsOf(calls, 'worktree'), []);
  });

  it('opens a branch again after its first open failed', async () => {
    const made = learningGit();
    let fetches = 0;
    const git: Git = async (cwd, args, options) => {
      if (args[0] === 'fetch' && ++fetches === 1) return failed('fatal: unable to access\n');
      return made.git(cwd, args, options);
    };
    const worktrees = opener(git);
    await assert.rejects(worktrees.open(BRANCH), /git fetch failed/);
    const path = await worktrees.open(BRANCH);
    assert.equal(made.added.size, 1);
    assert.ok(existsSync(path));
    assert.equal(fetches, 2);
  });

  it('replaces the folder a run before left for the branch, adding it where git already knows it', async () => {
    const first = learningGit();
    const path = await opener(first.git).open(BRANCH);
    writeFileSync(join(path, 'left-over.txt'), 'x\n');
    const again = learningGit();
    assert.equal(await opener(again.git).open(BRANCH), path);
    assert.equal(existsSync(join(path, 'left-over.txt')), false);
    const [added] = callsOf(again.calls, 'worktree');
    assert.ok(added?.includes('--force'), JSON.stringify(added));
  });

  describe('a link in the repository', { skip: process.platform === 'win32' }, () => {
    const linked = async (name: string, to: string) => {
      const { git } = learningGit();
      const worktrees = opener(git);
      const path = await worktrees.open(BRANCH);
      symlinkSync(to, join(path, name));
      return { worktrees, path };
    };

    it('refuses a file below a folder that is a link out of the worktree, and writes nothing there', async () => {
      const outside = join(workRoot, 'outside');
      mkdirSync(outside);
      const { worktrees, path } = await linked('house-yeast', outside);
      await assert.rejects(
        worktrees.write(path, [{ path: 'house-yeast/rule.md', text: 'x\n' }]),
        /through a link/,
      );
      assert.equal(existsSync(join(outside, 'rule.md')), false);
    });

    it('replaces a file that is a link by a file of its own, leaving what the link names as it was', async () => {
      const outside = join(workRoot, 'outside.txt');
      writeFileSync(outside, 'before\n');
      const { worktrees, path } = await linked('rule.md', outside);
      await worktrees.write(path, [{ path: 'rule.md', text: 'after\n' }]);
      assert.equal(readFileSync(outside, 'utf8'), 'before\n');
      assert.equal(lstatSync(join(path, 'rule.md')).isSymbolicLink(), false);
      assert.equal(readFileSync(join(path, 'rule.md'), 'utf8'), 'after\n');
    });
  });
});
