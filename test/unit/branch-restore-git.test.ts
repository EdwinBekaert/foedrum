// Putting files of an attempt's branch back as the base has them, the shell: the git
// commands it builds, as a fake git records them, on answers of the shapes git prints. No process
// starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openBranchRestore } from '../../src/workspace/branch-restore-git.ts';
import type { Git, GitOptions } from '../../src/workspace/git.ts';
import { recordedTree, suiteFolders } from '../helpers/attempt-worktrees.ts';

const REVISION = 'refs/heads/foedrum/12-1/implement/1';
const TIP = '1'.repeat(40);
const BASE = '2'.repeat(40);
const TIP_TREE = '3'.repeat(40);
const NEW_TREE = '4'.repeat(40);
const COMMIT = '5'.repeat(40);
const BLOB = '6'.repeat(40);
const KEPT = 'defaults/lenses/diff/kept.md';
const ADDED = 'defaults/lenses/diff/added.md';
const MESSAGE = 'Put the text back';

interface Call {
  args: readonly string[];
  options: GitOptions | undefined;
}

/** A git that answers as git prints, for a clone whose base holds `KEPT` and not `ADDED`. */
const fakeGit = (written: string) => {
  const calls: Call[] = [];
  const ok = (stdout: string) => ({ code: 0, stdout, stderr: '' });
  const git: Git = async (_cwd, args, options) => {
    calls.push({ args, options });
    switch (args[0]) {
      case 'rev-parse':
        if (args.includes('--git-common-dir')) return ok('/clone/.git\n');
        return ok(args.at(-1) === `${TIP}^{tree}` ? `${TIP_TREE}\n` : `${TIP}\n`);
      case 'ls-tree':
        return ok(`100755 blob ${BLOB}\t${KEPT}\0`);
      case 'write-tree':
        return ok(`${written}\n`);
      case 'commit-tree':
        return ok(`${COMMIT}\n`);
      default:
        return ok('');
    }
  };
  const named = (name: string) => calls.filter(({ args }) => args[0] === name);
  return { git, calls, named };
};

const restore = (git: Git, id = () => 'one') => openBranchRestore({ git, clone: '/clone', id });

describe('putting files back as the base has them on an attempt branch', () => {
  it('commits on the branch’s tip the base’s entry of each file, and removes one the base lacks', async () => {
    const { git, named } = fakeGit(NEW_TREE);
    await restore(git)(REVISION, BASE, [KEPT, ADDED], MESSAGE);
    const [update] = named('update-index');
    // The mode and object the base has, a mode 0 for the file it lacks, each path ended by a NUL.
    assert.equal(
      update?.options?.stdin,
      `100755 ${BLOB}\t${KEPT}\0` + `0 ${'0'.repeat(40)}\t${ADDED}\0`,
    );
    assert.deepEqual(update?.args, ['update-index', '-z', '--index-info']);
    const [commit] = named('commit-tree');
    assert.deepEqual(commit?.args, ['commit-tree', NEW_TREE, '-p', TIP, '-m', MESSAGE]);
    assert.equal(commit?.options?.env?.GIT_AUTHOR_NAME, 'Foedrum');
    assert.equal(commit?.options?.env?.GIT_COMMITTER_NAME, 'Foedrum');
    assert.equal(commit?.options?.env?.GIT_AUTHOR_EMAIL, 'foedrum@localhost');
    assert.equal(commit?.options?.env?.GIT_COMMITTER_EMAIL, 'foedrum@localhost');
    // The branch moves from the tip the tree was made from, to the new commit.
    assert.deepEqual(named('update-ref')[0]?.args, ['update-ref', REVISION, COMMIT, TIP]);
  });

  it('reads the base’s files as written, never as pathspecs with magic', async () => {
    const { git, named } = fakeGit(NEW_TREE);
    await restore(git)(REVISION, BASE, [KEPT, ADDED], MESSAGE);
    const [read] = named('ls-tree');
    assert.deepEqual(read?.args, ['ls-tree', '-z', '--full-tree', BASE, '--', KEPT, ADDED]);
    assert.equal(read?.options?.env?.GIT_LITERAL_PATHSPECS, '1');
  });

  it('works in an index file of its own, under the clone’s git directory', async () => {
    const { git, calls } = fakeGit(NEW_TREE);
    await restore(git)(REVISION, BASE, [KEPT], MESSAGE);
    const indexed = calls
      .filter(({ args }) => ['read-tree', 'update-index', 'write-tree'].includes(args[0] ?? ''))
      .map(({ options }) => options?.env?.GIT_INDEX_FILE);
    assert.equal(indexed.length, 3);
    assert.ok(indexed.every((file) => file === indexed[0]));
    assert.match(String(indexed[0]), /[\\/]clone[\\/]\.git[\\/]foedrum-restore-one\.index$/);
  });

  it('gives two restores two index files, so two batches never share one', async () => {
    const used: unknown[] = [];
    for (const id of ['one', 'two']) {
      const { git, named } = fakeGit(NEW_TREE);
      await restore(git, () => id)(REVISION, BASE, [KEPT], MESSAGE);
      used.push(named('read-tree')[0]?.options?.env?.GIT_INDEX_FILE);
    }
    assert.notEqual(used[0], used[1]);
  });

  it('commits nothing when the files are as the base has them already, so a repeat changes nothing', async () => {
    const { git, named } = fakeGit(TIP_TREE);
    await restore(git)(REVISION, BASE, [KEPT], MESSAGE);
    assert.equal(named('write-tree').length, 1);
    assert.deepEqual([named('commit-tree').length, named('update-ref').length], [0, 0]);
  });

  it('refuses a revision that is no ref of an attempt branch, before git runs', async () => {
    for (const revision of [TIP, 'refs/heads/main', 'foedrum/12-1/implement/1']) {
      const { git, calls } = fakeGit(NEW_TREE);
      await assert.rejects(restore(git)(revision, BASE, [KEPT], MESSAGE), /is no attempt branch/);
      assert.deepEqual(calls, []);
    }
  });

  it('refuses a base that is no full sha', async () => {
    const { git, named } = fakeGit(NEW_TREE);
    await assert.rejects(restore(git)(REVISION, 'main', [KEPT], MESSAGE), /full commit sha|sha/i);
    assert.equal(named('commit-tree').length, 0);
  });
});

describe('the worktree that has the attempt branch checked out', () => {
  const OTHER = '/attempts/12-1/implement/10';
  const listing = (branches: Record<string, string>): string =>
    Object.entries(branches)
      .map(([path, branch]) => `worktree ${path}\0HEAD ${TIP}\0branch refs/heads/${branch}\0\0`)
      .join('');

  const nextFolder = suiteFolders('branch-restore-git');

  interface Seen {
    cwd: string;
    args: readonly string[];
    options: GitOptions | undefined;
  }

  /** The restore over a fake git that lists `branches` as the worktrees of the clone `common` is in. */
  const run = async (
    written: string,
    branches: Record<string, string>,
    common = '/clone/.git',
    seen: Seen[] = [],
  ) => {
    const { git } = fakeGit(written);
    const recording: Git = async (cwd, args, options) => {
      seen.push({ cwd, args, options });
      if (args.includes('--git-common-dir')) return { code: 0, stdout: `${common}\n`, stderr: '' };
      if (args[0] === 'worktree') return { code: 0, stdout: listing(branches), stderr: '' };
      return git(cwd, args, options);
    };
    await restore(recording)(REVISION, BASE, [KEPT], MESSAGE);
    return seen;
  };

  it('is brought along to the new commit after the branch moves, through its record under the clone', async () => {
    const { path, common, pinned } = recordedTree(nextFolder());
    const branches = {
      [OTHER]: 'foedrum/12-1/implement/10',
      [path]: 'foedrum/12-1/implement/1',
    };
    const seen = await run(NEW_TREE, branches, common);
    const moved = seen.findIndex(({ args }) => args[0] === 'update-ref');
    const along = seen.findIndex(({ cwd }) => cwd === path);
    assert.ok(moved >= 0 && along > moved, JSON.stringify(seen));
    assert.deepEqual(seen[along]?.args, [...pinned, 'read-tree', '-u', '-m', TIP, COMMIT]);
    assert.equal(seen[along]?.options?.config?.['core.fsmonitor'], 'false');
    assert.deepEqual(
      seen.filter(({ cwd }) => cwd === OTHER),
      [],
    );
  });

  it('runs no git in a worktree the clone has no record of, and says so', async () => {
    const seen: Seen[] = [];
    const branches = { [OTHER]: 'foedrum/12-1/implement/1' };
    const { common } = recordedTree(nextFolder());
    await assert.rejects(run(NEW_TREE, branches, common, seen), /has no record of the worktree/);
    assert.ok(seen.every(({ cwd }) => cwd !== OTHER));
  });

  it('is not touched when no worktree has the branch, or nothing was committed', async () => {
    const elsewhere = await run(NEW_TREE, { [OTHER]: 'foedrum/12-1/implement/10' });
    assert.ok(elsewhere.some(({ args }) => args[0] === 'update-ref'));
    assert.ok(elsewhere.every(({ cwd }) => cwd !== OTHER));
    const { path, common } = recordedTree(nextFolder());
    const unchanged = await run(TIP_TREE, { [path]: 'foedrum/12-1/implement/1' }, common);
    assert.ok(unchanged.every(({ cwd }) => cwd !== path));
  });
});
