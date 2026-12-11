// Whether a worktree holds nothing but a step's own out doc (#316), read on a fake of git's answers.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  cleanWorktree,
  type PendingMerge,
  type WorktreeMerge,
} from '../../src/engine/base-merge.ts';

const pendingMerge: PendingMerge = { tip: 'b'.repeat(40), files: [] };

/** A worktree that answers `pending` and `dirty`, and records the out doc `dirty` was asked to spare. */
const worktreeOf = (held: { pending?: PendingMerge; dirty?: boolean }) => {
  const spared: Array<string | undefined> = [];
  const worktree: WorktreeMerge = {
    head: async () => 'a'.repeat(40),
    parents: async () => [],
    abort: async () => {},
    pending: async () => held.pending,
    dirty: async (_path, outDoc) => {
      spared.push(outDoc);
      return held.dirty === true;
    },
    merge: async () => ({ kind: 'merged', commit: 'c'.repeat(40) }),
  };
  return { merge: { worktree }, spared };
};

describe('cleanWorktree', () => {
  it('is clean with no merge in progress and no change, sparing the out doc', async () => {
    const { merge, spared } = worktreeOf({});
    assert.equal(await cleanWorktree(merge, '/work', 'out.md'), true);
    assert.deepStrictEqual(spared, ['out.md']);
  });

  it('is not clean while a merge is in progress', async () => {
    const { merge, spared } = worktreeOf({ pending: pendingMerge });
    assert.equal(await cleanWorktree(merge, '/work', 'out.md'), false);
    assert.deepStrictEqual(spared, []);
  });

  it('is not clean when the tree holds a change', async () => {
    const { merge } = worktreeOf({ dirty: true });
    assert.equal(await cleanWorktree(merge, '/work', 'out.md'), false);
  });

  it('is not clean with no merge to read the worktree with', async () => {
    assert.equal(await cleanWorktree(undefined, '/work', 'out.md'), false);
  });

  it('is not clean with no worktree folder to read', async () => {
    const { merge, spared } = worktreeOf({});
    assert.equal(await cleanWorktree(merge, undefined, 'out.md'), false);
    assert.deepStrictEqual(spared, []);
  });
});
