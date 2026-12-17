// What git answers for a 12-character commit name is taken only when it is a commit that starts with
// the name (ADR 1881a): git reads a name that is also a tag or a branch of the clone as that ref, and
// the commit of a ref is not the commit the findings file named. On a fake git: no process starts.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { openAttemptWorktrees } from '../../src/workspace/attempt-worktrees-git.ts';
import { fakeGit, ok, suiteFolders } from '../helpers/attempt-worktrees.ts';

const SHORT = 'abcdef012345';
const OTHER = ['0123456789ab', 'cdef'.repeat(7)].join('');

describe('resolveCommit takes only a commit that starts with the name (ADR 1881a)', () => {
  const nextFolder = suiteFolders('attempt-worktrees-resolve-answer');
  let clone: string;
  let workRoot: string;

  beforeEach(() => {
    const folder = nextFolder();
    clone = join(folder, 'clone');
    workRoot = join(folder, 'work');
    mkdirSync(join(clone, '.git', 'worktrees'), { recursive: true });
  });

  it('gives none when git answers the commit of a ref of that name, which starts with other characters', async () => {
    const { git } = fakeGit(() => ok(`${OTHER}\n`));
    const { resolveCommit } = openAttemptWorktrees({
      git,
      workRoot,
      repo: 'acme/app',
      clone,
      own: { url: 'https://github.com/acme/app.git', root: join(workRoot, 'git'), id: () => 'f1' },
    });
    assert.ok(resolveCommit, 'the manager of a clone resolves a commit name');
    assert.equal(await resolveCommit(SHORT), undefined);
  });
});
