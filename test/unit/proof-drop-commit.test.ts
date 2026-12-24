// A delete of proof whose commit failed: the folders are gone from the proof worktree, and the
// delete is on no branch yet. Played on a fake git and a folder in the checkout: no git starts.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { proofShelf } from '../../src/engine/proof.ts';
import { type Answer, failed, fakeGit, suiteFolders } from '../helpers/attempt-worktrees.ts';

const folderOf = suiteFolders('proof-drop-commit');

describe('a proof delete whose commit failed', () => {
  it('is staged, committed and pushed by the next drop, though no folder is left on disk', async () => {
    const root = folderOf();
    const worktree = join(root, 'proof');
    mkdirSync(join(worktree, '.git'), { recursive: true });
    mkdirSync(join(worktree, 'web-7'));
    let broken = true;
    const answer: Answer = (_cwd, args) =>
      broken && args[0] === 'commit' ? failed('fatal: cannot lock ref\n') : undefined;
    const fake = fakeGit(answer);
    const shelf = proofShelf({
      git: fake.git,
      clone: join(root, 'clone'),
      worktree,
      batchesOf: () => ['web-7'],
    });
    await assert.rejects(shelf.drop(['2026-05-14']), /cannot lock ref/);
    broken = false;
    const before = fake.calls.length;
    await shelf.drop(['2026-05-14']);
    assert.deepEqual(
      fake.calls.slice(before).map(([, name]) => name),
      ['add', 'commit', 'push'],
    );
  });
});
