// The merge of the base before a batch's last check (ADR 0164), the shell, on a fake git that
// records every call (ADR 0021): git runs in the worktree through its record under the clone,
// never by discovery (ADR 0029), a merge found after a kill is read from HEAD and its parents, one
// left in progress is aborted (ADR 0033), and a failed merge with nothing in conflict throws
// git's reason. The conflicts, a conflict kept in progress (ADR 0244) and its conclusion are read
// from git's own output, recorded once in test/fixtures/git/base-merge/.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { type BaseMerge, baseMergeTarget } from '../../src/engine/base-merge.ts';
import { openWorktreeMerge } from '../../src/workspace/base-merge-git.ts';
import type { GitResult } from '../../src/workspace/git.ts';
import { type Answer, failed, fakeGit, ok, suiteFolders } from '../helpers/attempt-worktrees.ts';

const START = 'a'.repeat(40);
const TIP = 'b'.repeat(40);
const MERGED = 'c'.repeat(40);
const KEY = '["12-1","green",1,"merge_base"]';
const nextFolder = suiteFolders('base-merge-git');

/** git's own refusal of a merge that would overwrite an untracked file, captured from git 2.56. */
const OVERWRITE: GitResult = {
  code: 2,
  stdout: '',
  stderr:
    'error: The following untracked working tree files would be overwritten by merge:\n\tother.txt\nPlease move or remove them before you merge.\nAborting\nMerge with strategy ort failed.\n',
};

/**
 * A clone with one worktree record, whose gitdir file names the worktree at `path`, and a fake
 * git that names the clone's common directory and answers the calls in the worktree by `answer`,
 * given the arguments after `--git-dir` and `--work-tree`.
 */
const worktreeIn = (
  answer: Answer,
  tip = TIP,
  /** The answer to the nth ask of the common directory; the clone's, when it names none. */
  named: (ask: number) => GitResult | undefined = () => undefined,
) => {
  const folder = nextFolder();
  const clone = join(folder, 'clone');
  const common = join(clone, '.git');
  const record = join(common, 'worktrees', 'tree');
  const path = join(folder, 'tree');
  mkdirSync(record, { recursive: true });
  mkdirSync(path);
  writeFileSync(join(record, 'gitdir'), `${join(path, '.git')}\n`);
  let asks = 0;
  const fake = fakeGit((cwd, args) => {
    if (args.includes('--git-common-dir')) {
      asks += 1;
      return named(asks) ?? ok(`${common}\n`);
    }
    return answer(cwd, args.slice(2));
  });
  const merge: BaseMerge = {
    base: 'main',
    push: { baseTip: async () => tip, isAncestor: async () => false },
    worktree: openWorktreeMerge({ git: fake.git, clone }),
  };
  /** The calls in the worktree, without the record's two options, which each one leads with. */
  const inWorktree = () =>
    fake.calls.flatMap(([cwd, ...args]) => {
      if (cwd !== path) return [];
      assert.deepEqual(args.slice(0, 2), [`--git-dir=${record}`, `--work-tree=${path}`]);
      return [args.slice(2)];
    });
  return { folder, clone, common, path, merge, git: fake.git, calls: fake.calls, inWorktree };
};

/** How often the calls asked git for the clone's common directory. */
const commonDirAsks = (calls: readonly (readonly string[])[]): number =>
  calls.filter((call) => call.includes('--git-common-dir')).length;

const HEAD = ['rev-parse', '--verify', '--quiet', '--end-of-options', 'HEAD^{commit}'];
const MERGE_HEAD = ['rev-parse', '--verify', '--quiet', '--end-of-options', 'MERGE_HEAD'];
const same = (args: readonly string[], expected: readonly string[]) =>
  args.join(' ') === expected.join(' ');

describe('openWorktreeMerge, through baseMergeTarget (ADR 0164)', () => {
  it('finds the merge a killed run made from HEAD and its parents, read through the worktree record (ADR 0033, ADR 0029)', async () => {
    const tree = worktreeIn((_cwd, args) => {
      if (same(args, HEAD)) return ok(`${MERGED}\n`);
      if (args[0] === 'rev-list') return ok(`${MERGED} ${START} ${TIP}\n`);
      return undefined;
    });
    const target = baseMergeTarget(tree.merge, { path: tree.path, start: START }, 'green');
    assert.deepEqual(await target.find(KEY), { result: { base: TIP, merged: MERGED } });
    assert.deepEqual(tree.calls[0]?.slice(0, 2), [tree.clone, 'rev-parse']);
    assert.deepEqual(tree.inWorktree(), [
      HEAD,
      ['rev-list', '--parents', '--max-count=1', '--end-of-options', MERGED],
    ]);
  });

  it('aborts a merge a killed run left in progress, and finds nothing; aborts none when none is', async () => {
    for (const inProgress of [true, false]) {
      const tree = worktreeIn((_cwd, args) => {
        if (same(args, HEAD)) return ok(`${START}\n`);
        if (same(args, MERGE_HEAD)) return inProgress ? ok(`${TIP}\n`) : failed('');
        return undefined;
      });
      const target = baseMergeTarget(tree.merge, { path: tree.path, start: START }, 'green');
      assert.equal(await target.find(KEY), undefined);
      assert.deepEqual(tree.inWorktree(), [
        HEAD,
        MERGE_HEAD,
        ...(inProgress ? [['merge', '--abort']] : []),
      ]);
    }
  });

  it('merges a base that moved as a commit of its own, and records the HEAD the merge made', async () => {
    let merged = false;
    const tree = worktreeIn((_cwd, args) => {
      if (args[0] === 'merge') {
        merged = true;
        return ok('');
      }
      if (same(args, HEAD)) return ok(`${merged ? MERGED : START}\n`);
      return undefined;
    });
    const target = baseMergeTarget(tree.merge, { path: tree.path, start: START }, 'green');
    assert.deepEqual(await target.apply(KEY), { base: TIP, merged: MERGED });
    assert.deepEqual(tree.inWorktree(), [
      [
        'merge',
        '--no-ff',
        '--no-edit',
        '--no-verify',
        '-m',
        'Merge main before green',
        '--end-of-options',
        TIP,
      ],
      HEAD,
    ]);
  });

  it("throws with git's reason when the merge fails with nothing in conflict, and aborts nothing", async () => {
    const tree = worktreeIn((_cwd, args) => {
      if (args[0] === 'merge') return OVERWRITE;
      // git refused before it merged anything: no merge in progress, no file unmerged.
      if (same(args, MERGE_HEAD)) return failed('');
      return undefined;
    });
    const target = baseMergeTarget(tree.merge, { path: tree.path, start: START }, 'green');
    await assert.rejects(target.apply(KEY), {
      message:
        'git merge failed: error: The following untracked working tree files would be overwritten by merge:',
    });
    assert.deepEqual(tree.inWorktree(), [
      [
        'merge',
        '--no-ff',
        '--no-edit',
        '--no-verify',
        '-m',
        'Merge main before green',
        '--end-of-options',
        TIP,
      ],
      ['diff', '--no-ext-diff', '--name-only', '--diff-filter=U', '-z'],
      MERGE_HEAD,
    ]);
  });

  it('fails when the clone has no record of the worktree, before git runs in it', async () => {
    const tree = worktreeIn(() => undefined);
    const elsewhere = join(tree.path, '..', 'elsewhere');
    const target = baseMergeTarget(tree.merge, { path: elsewhere, start: START }, 'green');
    await assert.rejects(target.find(KEY), {
      message: `${tree.clone} has no record of the worktree ${elsewhere}`,
    });
    assert.deepEqual(tree.inWorktree(), []);
  });
});

describe("openWorktreeMerge's common git directory, asked once per opened merge", () => {
  const atStart = (_cwd: string, args: readonly string[]) =>
    same(args, HEAD) ? ok(`${START}\n`) : undefined;

  it('asks the clone for its common git directory once, for every git call of a merge that conflicts', async () => {
    const tree = worktreeIn((_cwd, args) => {
      if (args[0] === 'merge' && args[1] === '--no-ff') return failed('');
      if (args[0] === 'diff') return ok('a.txt\0');
      if (same(args, MERGE_HEAD)) return ok(`${TIP}\n`);
      return undefined;
    });
    const target = baseMergeTarget(tree.merge, { path: tree.path, start: START }, 'green');
    assert.deepEqual(await target.apply(KEY), { base: TIP, conflicts: ['a.txt'] });
    // The merge, the diff, the MERGE_HEAD read and the abort, each through the worktree's record.
    assert.equal(tree.inWorktree().length, 4);
    assert.equal(commonDirAsks(tree.calls), 1);
  });

  it("reads the clone's worktree records on every call: a worktree added after the first call is found, with no second ask of the common directory", async () => {
    const tree = worktreeIn(atStart);
    await tree.merge.worktree.head(tree.path);
    const later = join(tree.folder, 'later');
    const record = join(tree.common, 'worktrees', 'later');
    mkdirSync(record, { recursive: true });
    mkdirSync(later);
    writeFileSync(join(record, 'gitdir'), `${join(later, '.git')}\n`);
    assert.equal(await tree.merge.worktree.head(later), START);
    assert.deepEqual(tree.calls.at(-1)?.slice(0, 3), [
      later,
      `--git-dir=${record}`,
      `--work-tree=${later}`,
    ]);
    assert.equal(commonDirAsks(tree.calls), 1);
  });

  it('asks again after an ask that failed, and then keeps the answer it got', async () => {
    const tree = worktreeIn(atStart, TIP, (ask) => (ask === 1 ? failed() : undefined));
    const { worktree } = tree.merge;
    await assert.rejects(
      worktree.head(tree.path),
      /git rev-parse failed: fatal: simulated failure/,
    );
    assert.equal(await worktree.head(tree.path), START);
    assert.equal(await worktree.head(tree.path), START);
    assert.equal(commonDirAsks(tree.calls), 2);
  });

  it('keeps no answer past the merge it was opened for: another one opened on the clone asks for itself', async () => {
    const tree = worktreeIn(atStart);
    const other = openWorktreeMerge({ git: tree.git, clone: tree.clone });
    for (const worktree of [tree.merge.worktree, other, tree.merge.worktree, other]) {
      assert.equal(await worktree.head(tree.path), START);
    }
    assert.equal(commonDirAsks(tree.calls), 2);
  });
});

/** What git wrote, recorded once by hand: test/fixtures/git/base-merge/README.md says how. */
const recorded = (name: string): string =>
  readFileSync(join(import.meta.dirname, '..', 'fixtures', 'git', 'base-merge', name), 'utf8');

describe("openWorktreeMerge on git's own output, recorded once (ADR 0164, ADR 0244)", () => {
  // The recording's commits: the attempt's start, the base's tip, and the merge once concluded.
  const start = '744be99033b5c9c2d0d1384d91ba69dcffd963fb';
  const tip = '4670b203b2ddb9d45a762f37c4f490a89f300836';
  const concluded = 'f21b847ceeb83f2b9b4cede942bf606b5d1d0168';
  const STATUS = ['status', '--porcelain=v2', '-z', '--untracked-files=no', '--ignore-submodules'];
  const GREP = ['--literal-pathspecs', 'grep', '-l', '-z', '-I', '-e', '^<<<<<<< ', '--'];
  /** git's answer to the merge that conflicts: exit code 1; its text is never read. */
  const CONFLICTED = failed('');
  const files = [
    { path: 'logo.png', status: 'both modified', unmarked: true },
    { path: 'old.txt', status: 'deleted by them', unmarked: true },
    { path: 'readme.txt', status: 'both modified' },
  ];

  it('names the files git lists as unmerged, and aborts the merge', async () => {
    const tree = worktreeIn((_cwd, args) => {
      if (args[0] === 'merge' && args[1] === '--no-ff') return CONFLICTED;
      if (same(args, MERGE_HEAD)) return ok(recorded('merge-head.txt'));
      if (args[0] === 'diff') return ok(recorded('conflicts.z'));
      return undefined;
    }, tip);
    const target = baseMergeTarget(tree.merge, { path: tree.path, start }, 'green');
    assert.deepEqual(await target.apply(KEY), {
      base: tip,
      conflicts: ['logo.png', 'old.txt', 'readme.txt'],
    });
    assert.deepEqual(tree.inWorktree().slice(1), [
      ['diff', '--no-ext-diff', '--name-only', '--diff-filter=U', '-z'],
      MERGE_HEAD,
      ['merge', '--abort'],
    ]);
  });

  it('keeps a conflict in progress with each file as git status names it, and marks the ones git grep finds no marker in', async () => {
    const tree = worktreeIn((_cwd, args) => {
      if (same(args, HEAD)) return ok(`${start}\n`);
      if (args[0] === 'merge') return CONFLICTED;
      if (same(args, MERGE_HEAD)) return ok(recorded('merge-head.txt'));
      if (same(args, STATUS)) return ok(recorded('kept-status.z'));
      if (args[1] === 'grep') return ok(recorded('kept-grep.z'));
      return undefined;
    }, tip);
    const target = baseMergeTarget(tree.merge, { path: tree.path, start }, 'implement', true);
    assert.deepEqual(await target.apply(KEY), { base: tip, kept: { files, more: 0 } });
    assert.deepEqual(tree.inWorktree().at(-1), [...GREP, 'logo.png', 'old.txt', 'readme.txt']);
    assert.ok(!tree.inWorktree().some((args) => same(args, ['merge', '--abort'])));
  });

  it('finds a kept merge half resolved with the files still unmerged, when git grep finds no marker in any', async () => {
    const tree = worktreeIn((_cwd, args) => {
      if (same(args, MERGE_HEAD)) return ok(recorded('merge-head.txt'));
      if (same(args, STATUS)) return ok(recorded('half-status.z'));
      // git grep found no file: nothing written, exit code 1.
      if (args[1] === 'grep') return failed('');
      return undefined;
    }, tip);
    const target = baseMergeTarget(tree.merge, { path: tree.path, start }, 'implement', true);
    assert.deepEqual(await target.find(KEY), {
      result: { base: tip, kept: { files: files.slice(0, 2), more: 0 } },
    });
    assert.deepEqual(tree.inWorktree().at(-1), [...GREP, 'logo.png', 'old.txt']);
  });

  it('finds the kept merge a brewer committed, from its parents as git lists them', async () => {
    const tree = worktreeIn((_cwd, args) => {
      if (same(args, MERGE_HEAD)) return failed('');
      if (same(args, HEAD)) return ok(`${concluded}\n`);
      if (args[0] === 'rev-list') return ok(recorded('concluded-rev-list.txt'));
      return undefined;
    }, tip);
    const target = baseMergeTarget(tree.merge, { path: tree.path, start }, 'implement', true);
    assert.deepEqual(await target.find(KEY), { result: { base: tip, merged: concluded } });
  });
});
