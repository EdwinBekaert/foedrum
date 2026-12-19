import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { openAttemptWorktrees } from '../../src/workspace/attempt-worktrees-git.ts';
import { fakeGit, ok, porcelain, suiteFolders, TIP } from '../helpers/attempt-worktrees.ts';

describe("the cleanup of a repository clone's packed-refs.lock", () => {
  const nextFolder = suiteFolders('attempt-worktrees-packed-refs');

  it('reports a lock it cannot read, and goes on to delete the branches', async () => {
    const dir = nextFolder();
    const clone = join(dir, 'clone');
    const workRoot = join(dir, 'work');
    const lock = join(clone, '.git', 'packed-refs.lock');
    mkdirSync(join(clone, '.git'), { recursive: true });
    // A link to itself, whose stat fails with ELOOP.
    symlinkSync(lock, lock, 'junction');
    const branch = 'foedrum/12-1/fine/1';
    const { git } = fakeGit((_cwd, args) => {
      if (args[0] === 'rev-parse') return ok(`${join(clone, '.git')}\n`);
      if (args[0] === 'worktree') return ok(porcelain([{ path: clone, branch: 'main' }]));
      if (args[0] === 'for-each-ref') return ok(`${branch}\0${TIP}\n`);
      return undefined;
    });
    const own = { url: 'https://github.com/acme/app.git', root: join(workRoot, 'git-dirs') };
    const worktrees = openAttemptWorktrees({ git, workRoot, repo: 'acme/app', clone, own });

    const report = await worktrees.clean({ batches: new Map([['12-1', 'ended']]), leased: [] });

    assert.equal(report.failed.length, 1, report.failed.join('\n'));
    assert.ok(report.failed[0]?.startsWith(`could not clean ${lock}: ELOOP`), report.failed[0]);
    assert.deepEqual(report.done, [`deleted branch ${branch}`]);
  });
});
