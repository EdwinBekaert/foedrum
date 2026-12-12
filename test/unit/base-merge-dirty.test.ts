// Whether an attempt's worktree holds a change (#316), on a fake git that records every call: the
// answer is whether `git status --porcelain` lists anything but the step's own untracked out doc,
// in the worktree through its record under the clone, as every other call of the merge shell is.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { openWorktreeMerge } from '../../src/workspace/base-merge-git.ts';
import { fakeGit, ok, suiteFolders } from '../helpers/attempt-worktrees.ts';

const nextFolder = suiteFolders('base-merge-dirty');

/** What git prints for a tracked file modified in the worktree, and for untracked ones. */
const MODIFIED = ' M src/a.ts\n';
const UNTRACKED = '?? notes.txt\n';
const OUT_DOC = '?? blend.md\n';

/** A clone with one worktree record, and a fake git that answers `git status` with `status`. */
const worktreeWith = (status: string) => {
  const folder = nextFolder();
  const clone = join(folder, 'clone');
  const common = join(clone, '.git');
  const record = join(common, 'worktrees', 'tree');
  const path = join(folder, 'tree');
  mkdirSync(record, { recursive: true });
  mkdirSync(path);
  writeFileSync(join(record, 'gitdir'), `${join(path, '.git')}\n`);
  const inWorktree: string[][] = [];
  const fake = fakeGit((cwd, args) => {
    if (args.includes('--git-common-dir')) return ok(`${common}\n`);
    if (cwd !== path) return undefined;
    inWorktree.push([...args]);
    return ok(status);
  });
  return { worktree: openWorktreeMerge({ git: fake.git, clone }), path, record, inWorktree };
};

describe('openWorktreeMerge dirty (#316)', () => {
  it('is false when git lists nothing', async () => {
    const tree = worktreeWith('');
    assert.equal(await tree.worktree.dirty(tree.path, 'blend.md'), false);
  });

  it('is true for a tracked file modified', async () => {
    const tree = worktreeWith(MODIFIED);
    assert.equal(await tree.worktree.dirty(tree.path, 'blend.md'), true);
  });

  it('is true for an untracked file', async () => {
    const tree = worktreeWith(UNTRACKED);
    assert.equal(await tree.worktree.dirty(tree.path, 'blend.md'), true);
  });

  it('is false when the only untracked file is the out doc of the step', async () => {
    const tree = worktreeWith(OUT_DOC);
    assert.equal(await tree.worktree.dirty(tree.path, 'blend.md'), false);
  });

  it('is true for the out doc of another step, and for the out doc beside a change', async () => {
    const other = worktreeWith(OUT_DOC);
    assert.equal(await other.worktree.dirty(other.path, 'other.md'), true);
    const beside = worktreeWith(`${MODIFIED}${OUT_DOC}`);
    assert.equal(await beside.worktree.dirty(beside.path, 'blend.md'), true);
  });

  it('is true for the out doc when the step has none', async () => {
    const tree = worktreeWith(OUT_DOC);
    assert.equal(await tree.worktree.dirty(tree.path, undefined), true);
  });

  it('reads the status of the worktree through its record, untracked files listed', async () => {
    const tree = worktreeWith('');
    await tree.worktree.dirty(tree.path, 'blend.md');
    assert.deepStrictEqual(tree.inWorktree, [
      [
        `--git-dir=${tree.record}`,
        `--work-tree=${tree.path}`,
        'status',
        '--porcelain',
        '--untracked-files=normal',
        '--ignore-submodules',
      ],
    ]);
  });
});
