// The commit an attempt's branch is at, read in the clone (ADR 0478), on a fake git (ADR 0021).

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { openAttemptWorktrees } from '../../src/workspace/attempt-worktrees-git.ts';
import type { Git } from '../../src/workspace/git.ts';
import {
  attempt,
  branch,
  failed,
  fakeGit,
  ok,
  suiteFolders,
  TIP,
} from '../helpers/attempt-worktrees.ts';

describe('the tip of an attempt worktree with a fake git (ADR 0478)', () => {
  const nextFolder = suiteFolders('attempt-worktrees-tip');
  let clone: string;
  let workRoot: string;

  beforeEach(() => {
    const folder = nextFolder();
    clone = join(folder, 'clone');
    workRoot = join(folder, 'work');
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

  it("reads the commit of the attempt's branch in the clone", async () => {
    const { calls, git } = fakeGit(() => ok(`${TIP}\n`));

    assert.equal(await open(git).tip(attempt), TIP);
    assert.deepEqual(calls, [
      [
        clone,
        'rev-parse',
        '--verify',
        '--quiet',
        '--end-of-options',
        `refs/heads/${branch}^{commit}`,
      ],
    ]);
  });

  it('throws when the clone has no such branch', async () => {
    const { git } = fakeGit(() => failed(''));

    await assert.rejects(
      open(git).tip(attempt),
      new Error(`The branch ${branch} is no branch of ${clone}`),
    );
  });
});
