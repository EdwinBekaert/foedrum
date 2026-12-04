// A commit the clone never fetched, such as the tip a remote branch was left at, is in no history
// of the clone's: isAncestor answers false for it instead of failing (ADR 0507).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openBranchPush } from '../../src/workspace/branch-push-git.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';

const TIP = 'c'.repeat(40);
const OTHER = 'd'.repeat(40);
const clone = '/work/acme.api/clone';

const answered = (code: number, stderr = ''): GitResult => ({ code, stdout: '', stderr });

/** A git whose merge-base fails for a commit it lacks, and whose cat-file answers as given. */
const lacking = (catFile: GitResult) => {
  const calls: (readonly string[])[] = [];
  const git: Git = async (_cwd, args) => {
    calls.push(args);
    if (args[0] === 'merge-base') return answered(128, 'fatal: Not a valid commit name\n');
    return catFile;
  };
  return { git, calls };
};

describe('openBranchPush: isAncestor of a commit the clone lacks (ADR 0507)', () => {
  it('answers false when cat-file finds no such object, after asking merge-base', async () => {
    const { git, calls } = lacking(answered(1));
    assert.equal(await openBranchPush({ git, clone }).isAncestor(TIP, OTHER), false);
    assert.deepEqual(calls, [
      ['merge-base', '--is-ancestor', TIP, OTHER],
      ['cat-file', '-e', TIP],
    ]);
  });

  it('fails with merge-base’s reason when cat-file fails for another reason', async () => {
    const { git } = lacking(answered(128, 'fatal: unable to read\n'));
    await assert.rejects(openBranchPush({ git, clone }).isAncestor(TIP, OTHER), {
      message: 'git merge-base failed: fatal: Not a valid commit name',
    });
  });

  it('fails with merge-base’s reason when cat-file finds the object', async () => {
    const { git } = lacking(answered(0));
    await assert.rejects(openBranchPush({ git, clone }).isAncestor(TIP, OTHER), {
      message: 'git merge-base failed: fatal: Not a valid commit name',
    });
  });
});
