// The tip of the base the last fetch of the clone left, read with no fetch of its own (#345): the
// base merge of an attempt start takes it instead of fetching the base a second time. On a fake git.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { openAttemptWorktrees } from '../../src/workspace/attempt-worktrees-git.ts';
import type { Git } from '../../src/workspace/git.ts';
import { BASE, failed, fakeGit, ok, suiteFolders } from '../helpers/attempt-worktrees.ts';

describe('the base tip of the attempt worktrees with a fake git (#345)', () => {
  const nextFolder = suiteFolders('attempt-worktrees-base-tip');
  let clone: string;
  let workRoot: string;

  beforeEach(() => {
    const folder = nextFolder();
    clone = join(folder, 'clone');
    workRoot = join(folder, 'work');
    mkdirSync(join(clone, '.git', 'worktrees'), { recursive: true });
  });

  const open = (git: Git) => {
    const worktrees = openAttemptWorktrees({
      git,
      workRoot,
      repo: 'acme/app',
      clone,
      own: { url: 'https://github.com/acme/app.git', root: join(workRoot, 'git'), id: () => 'f1' },
    });
    const { baseTip } = worktrees;
    assert.ok(baseTip, 'the manager of a clone reads the tip of its base');
    return baseTip;
  };

  it('reads the commit the base is at in the clone with one rev-parse, and fetches nothing', async () => {
    const { calls, git } = fakeGit(() => ok(`${BASE}\n`));

    assert.equal(await open(git)('origin/main'), BASE);
    assert.deepEqual(calls, [
      [clone, 'rev-parse', '--verify', '--quiet', '--end-of-options', 'origin/main^{commit}'],
    ]);
  });

  it('never lets a base that looks like an option reach git as one', async () => {
    const { calls, git } = fakeGit(() => ok(`${BASE}\n`));

    await open(git)('--upload-pack=x');

    const [call] = calls;
    assert.ok(call !== undefined && calls.length === 1);
    assert.ok(call.indexOf('--end-of-options') < call.indexOf('--upload-pack=x^{commit}'));
  });

  it('throws, naming the base and the clone, when the clone has no such commit', async () => {
    const { git } = fakeGit(() => failed(''));

    await assert.rejects(open(git)('origin/main'), (error: Error) => {
      assert.match(error.message, /origin\/main/);
      assert.ok(error.message.includes(clone), error.message);
      return true;
    });
  });
});
