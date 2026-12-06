// The diff of a batch against its base, read in an attempt's worktree (#1402, ADR 1402), on a fake
// git that records every call (ADR 0021): through the worktree's record under the clone, as every
// call there is (ADR 0029), of full commits only, with no rename detection and no external diff.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { openWorktreeMerge } from '../../src/workspace/base-merge-git.ts';
import { type Answer, failed, fakeGit, ok, suiteFolders } from '../helpers/attempt-worktrees.ts';

const TIP = 'b'.repeat(40);
const START = 'a'.repeat(40);
const nextFolder = suiteFolders('base-merge-git-diff');

/** A worktree whose git answers the calls in it by `answer`; those it was asked, as git saw them. */
const worktreeIn = (answer: Answer) => {
  const folder = nextFolder();
  const clone = join(folder, 'clone');
  const common = join(clone, '.git');
  const record = join(common, 'worktrees', 'tree');
  const path = join(folder, 'tree');
  mkdirSync(record, { recursive: true });
  mkdirSync(path);
  writeFileSync(join(record, 'gitdir'), `${join(path, '.git')}\n`);
  const fake = fakeGit((cwd, args) => {
    if (args.includes('--git-common-dir')) return ok(`${common}\n`);
    return answer(cwd, args.slice(2));
  });
  const calls = () => fake.calls.filter(([cwd]) => cwd === path).map(([, ...args]) => args);
  return { path, record, calls, worktree: openWorktreeMerge({ git: fake.git, clone }) };
};

describe('openWorktreeMerge.diff (ADR 1402)', () => {
  it("reads the diff of a commit against its merge base with the base's tip, in the worktree", async () => {
    const diff = 'diff --git a/src/a.ts b/src/a.ts\n';
    const tree = worktreeIn(() => ok(diff));
    assert.equal(await tree.worktree.diff?.(tree.path, TIP, START), diff);
    assert.deepEqual(tree.calls(), [
      [
        `--git-dir=${tree.record}`,
        `--work-tree=${tree.path}`,
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--no-renames',
        `${TIP}...${START}`,
        '--',
      ],
    ]);
  });

  it("throws git's reason when git cannot read it", async () => {
    const tree = worktreeIn(() => failed('fatal: bad revision'));
    await assert.rejects(
      async () => tree.worktree.diff?.(tree.path, TIP, START),
      /git diff failed: fatal: bad revision/,
    );
  });

  it('reads no diff of a revision that is no full commit, which git could read as an option', async () => {
    const tree = worktreeIn(() => ok(''));
    await assert.rejects(
      async () => tree.worktree.diff?.(tree.path, '--output=x', START),
      /--output=x is no full commit sha/,
    );
    await assert.rejects(
      async () => tree.worktree.diff?.(tree.path, TIP, 'main'),
      /main is no full commit sha/,
    );
    assert.deepEqual(tree.calls(), []);
  });
});
