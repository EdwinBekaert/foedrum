// The commit a stocktake's earlier findings file names, resolved in the repository's own clone
// (ADR 1881a): the file is read from a branch more than one person may write to, and the name goes
// to git, so only 12 hexadecimal characters reach it, and the answer is the full sha the clone
// holds. On a fake git: no process starts.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { openAttemptWorktrees } from '../../src/workspace/attempt-worktrees-git.ts';
import type { Git } from '../../src/workspace/git.ts';
import { failed, fakeGit, ok, suiteFolders } from '../helpers/attempt-worktrees.ts';

const SHORT = 'abcdef012345';
const FULL = [SHORT, '6789'.repeat(7)].join('');

describe('the resolution of a 12-character commit name with a fake git (ADR 1881a)', () => {
  const nextFolder = suiteFolders('attempt-worktrees-resolve');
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
    const { resolveCommit } = worktrees;
    assert.ok(resolveCommit, 'the manager of a clone resolves a commit name');
    return resolveCommit;
  };

  it('gives the full sha the clone holds for the name, asking git in the clone and fetching nothing', async () => {
    const { calls, git } = fakeGit(() => ok(`${FULL}\n`));
    assert.equal(await open(git)(SHORT), FULL);
    assert.equal(calls.length, 1, JSON.stringify(calls));
    assert.equal(calls[0]?.[0], clone);
    assert.ok(
      calls[0]?.some((arg) => arg.includes(SHORT)),
      JSON.stringify(calls),
    );
    assert.ok(!calls.some((call) => call.includes('fetch')), JSON.stringify(calls));
  });

  it('gives none when the clone holds no commit of that name, or more than one', async () => {
    const { git } = fakeGit(() => failed(''));
    assert.equal(await open(git)(SHORT), undefined);
  });

  for (const name of [
    '--upload-pack=x',
    '',
    'abcdef01234',
    'abcdef0123456',
    'abcdef01234g',
    'abcdef01234\n',
    'abcdef012345\n',
    '../../etc/passwd',
    'HEAD',
    'origin/main',
    FULL,
  ]) {
    it(`refuses ${JSON.stringify(name)}, which is not 12 hexadecimal characters, before it reaches git`, async () => {
      const { calls, git } = fakeGit(() => ok(`${FULL}\n`));
      await assert.rejects(open(git)(name), /12 hexadecimal/);
      assert.deepEqual(calls, []);
    });
  }
});
