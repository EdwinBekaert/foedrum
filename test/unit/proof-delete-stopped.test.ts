// A proof delete that stopped before its commit, and a proof branch the remote no longer lists.
// Played on a fake git and folders in the checkout: no git starts.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { proofShelf } from '../../src/engine/proof.ts';
import { type Answer, failed, fakeGit, ok, suiteFolders } from '../helpers/attempt-worktrees.ts';

const folderOf = suiteFolders('proof-delete-stopped');
const first = '1'.repeat(40);
const second = '2'.repeat(40);

/** A shelf on an open proof worktree that drops the batch web-7. */
const shelfOn = (answer: Answer) => {
  const root = folderOf();
  const worktree = join(root, 'proof');
  mkdirSync(join(worktree, '.git'), { recursive: true });
  const fake = fakeGit(answer);
  const shelf = proofShelf({
    git: fake.git,
    clone: join(root, 'clone'),
    worktree,
    batchesOf: () => ['web-7'],
  });
  const pushes = () => fake.calls.filter(([, name]) => name === 'push').length;
  return { shelf, worktree, pushes };
};

describe('a proof delete that stopped before its commit', () => {
  it('is committed and pushed by the next drop, though the folder is gone from the disk', async () => {
    let head = first;
    let remote = first;
    let locked = true;
    const { shelf, worktree } = shelfOn((_cwd, args) => {
      switch (args[0]) {
        case 'commit':
          if (locked) return failed("fatal: Unable to create 'index.lock': File exists.\n");
          head = second;
          return ok();
        case 'push':
          remote = head;
          return ok();
        case 'ls-remote':
          return ok(`${remote}\trefs/heads/foedrum/proof\n`);
        case 'rev-parse':
          if (args.at(-1) === 'HEAD') return ok(`${head}\n`);
          return args.at(-1) === 'HEAD:web-7' && head === first
            ? ok(`${'a'.repeat(40)}\n`)
            : failed('');
        default:
          return undefined;
      }
    });
    mkdirSync(join(worktree, 'web-7'));
    await assert.rejects(shelf.drop(['2026-05-14']), /index\.lock/);
    locked = false;
    await shelf.drop(['2026-05-14']);
    assert.equal(remote, second);
  });

  it('throws when git cannot tell whether the commit still holds the folder', async () => {
    const { shelf } = shelfOn((_cwd, args) =>
      args.at(-1) === 'HEAD:web-7'
        ? { ...failed('fatal: bad object HEAD\n'), code: 128 }
        : undefined,
    );
    await assert.rejects(shelf.drop(['2026-05-14']), /bad object HEAD/);
  });
});

describe('a proof branch the remote does not list', () => {
  it('is not pushed back by a drop with nothing to delete', async () => {
    const { shelf, pushes } = shelfOn((_cwd, args) => {
      if (args[0] !== 'rev-parse') return undefined;
      return args.at(-1) === 'HEAD' ? ok(`${first}\n`) : failed('');
    });
    await shelf.drop(['2026-05-14']);
    assert.equal(pushes(), 0);
  });
});
