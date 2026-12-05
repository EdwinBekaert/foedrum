// The cleanup scripts' shells over git on git's own output (ADR 0021, ADR 1460): each on a git that
// answers with what git answered it once in real repositories (test/fixtures/git/cleanup/), and
// writes and removes the worktree files git did, so the lines and files the shells read are the
// ones git makes, not ones written by hand. No process starts.

import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { before, describe, it } from 'node:test';
import { removeScratch } from '../../scripts/remove-scratch.ts';
import { cleanupFolder, cleanWorktrees, gitThrough } from '../../scripts/worktrees-clean.ts';
import { NODE_FILES } from '../../src/workspace/old-files.ts';
import { suiteFolders } from '../helpers/attempt-worktrees.ts';
import { gitOnRecording } from '../helpers/recorded-worktree-git.ts';

// The calls that change a repository: what the cleanup may change in the main checkout.
const changes = (sent: string[][]): string[][] =>
  sent
    .map(([, ...args]) => args)
    .filter(([command, sub]) =>
      command === 'worktree' ? sub !== 'list' : ['update-ref', 'config'].includes(command ?? ''),
    );

// One recorded sequence: its cases run in order, each after the one before it, as the recording did.
describe("the worktree cleanup on git's recorded answers in a main checkout and its worktrees", () => {
  const nextFolder = suiteFolders('recorded-cleanup');
  let recorded: ReturnType<typeof gitOnRecording>;
  let main: string;
  const worktree = (name: string): string => recorded.path(`/work/main/.claude/worktrees/${name}`);
  const record = (name: string): string => recorded.path(`/work/main/.git/worktrees/${name}`);
  before(() => {
    recorded = gitOnRecording('cleanup/worktrees-clean', nextFolder());
    main = recorded.path('/work/main');
  });

  it('runs at session start in the main checkout only, as git names its git dir', async () => {
    const git = gitThrough(recorded.git);
    const open = worktree('9-open');

    // The hook's working directory is not the folder it runs in: git is asked about the latter.
    const elsewhere = recorded.path('/work/hub');
    const inWorktree = await cleanupFolder(
      ['--session-start'],
      { CLAUDE_PROJECT_DIR: open },
      elsewhere,
      git,
    );
    const inMain = await cleanupFolder(
      ['--session-start'],
      { CLAUDE_PROJECT_DIR: main },
      open,
      git,
    );

    assert.equal(inWorktree, undefined);
    assert.equal(inMain, main);
    assert.deepEqual(recorded.unanswered(), []);
  });

  it('removes the merged worktrees whose remote branch is gone with their branches, prunes the stale records, and keeps the rest with the reason', async () => {
    const lines = await cleanWorktrees(main, gitThrough(recorded.git), (pid) => pid === 4242, {
      files: NODE_FILES,
      now: () => Date.parse('2026-12-05T12:00:00Z'),
    });

    assert.deepEqual(lines, [
      'files deleted from .foedrum/tmp, older than 2 days: 0, left: 0',
      'kept worktree .claude/worktrees/10-dirty: it has uncommitted or untracked changes',
      'kept worktree .claude/worktrees/12-parent: not merged into origin/main',
      'kept worktree .claude/worktrees/13-live: locked by a live session (pid 4242)',
      // Read through its record, the git folder planted in it is an untracked change (ADR 0095).
      'kept worktree .claude/worktrees/18-forged: it has uncommitted or untracked changes',
      'kept worktree .claude/worktrees/8-develop: its remote branch still exists',
      'kept worktree .claude/worktrees/9-open: not merged into origin/main',
      // A worktree nested in another, whose record git wrote with a relative path.
      'pruned stale worktree .claude/worktrees/12-parent/.foedrum/tmp/12/scratch/tree: folder is gone',
      // A review scratch clone in its ignored .foedrum/ is just files.
      'removed worktree .claude/worktrees/15-reviewed',
      'deleted branch 15-reviewed',
      'could not clean .claude/worktrees/21-submodule: fatal: working trees containing submodules cannot be moved or removed',
      'removed worktree .claude/worktrees/7-merged',
      'deleted branch 7-merged',
      // The record without a gitdir file, read-only as Windows leaves it: the fetch's prune emptied it
      // and failed on the folder, as git said on stderr.
      'removed stale worktree record .git/worktrees/tree1: its gitdir file is missing',
    ]);
    for (const gone of [
      worktree('7-merged'),
      worktree('15-reviewed'),
      record('tree'),
      record('tree1'),
    ]) {
      assert.equal(existsSync(gone), false, gone);
    }
    assert.deepEqual(readdirSync(recorded.path('/work/main/.claude/worktrees')).sort(), [
      '10-dirty',
      '12-parent',
      '13-live',
      '18-forged',
      '21-submodule',
      '8-develop',
      '9-open',
    ]);
    const { commits } = recorded;
    assert.deepEqual(changes(recorded.sent()), [
      ['worktree', 'remove', '/work/main/.claude/worktrees/15-reviewed'],
      ['update-ref', '-d', 'refs/heads/15-reviewed', commits['15-reviewed'] ?? ''],
      ['config', '--remove-section', 'branch.15-reviewed'],
      ['worktree', 'remove', '/work/main/.claude/worktrees/21-submodule'],
      ['worktree', 'remove', '/work/main/.claude/worktrees/7-merged'],
      ['update-ref', '-d', 'refs/heads/7-merged', commits['7-merged'] ?? ''],
      ['config', '--remove-section', 'branch.7-merged'],
    ]);
    assert.deepEqual(recorded.unanswered(), []);
    assert.deepEqual(recorded.unused(), []);
  });
});

describe("the scratch removal on git's recorded answers (issue #61)", () => {
  const nextFolder = suiteFolders('recorded-scratch');

  it("removes a review's scratch folder and its tree's record, keeps another review's, and refuses the checkout", async () => {
    const recorded = gitOnRecording('cleanup/remove-scratch', nextFolder());
    const git = gitThrough(recorded.git);
    const main = recorded.path('/work/main');

    const removed = await removeScratch(main, '.foedrum/tmp/61/scratch', git);
    const refused = await removeScratch(main, '.', git);

    assert.deepEqual(removed, {
      ok: true,
      lines: [
        `removed ${recorded.path('/work/main/.foedrum/tmp/61/scratch')}`,
        'removed worktree record .git/worktrees/tree',
      ],
    });
    assert.equal(existsSync(recorded.path('/work/main/.foedrum/tmp/61/scratch')), false);
    assert.deepEqual(readdirSync(recorded.path('/work/main/.git/worktrees')), ['tree1']);
    assert.ok(existsSync(recorded.path('/work/main/.foedrum/tmp/58/scratch/tree/.git')));
    assert.equal(refused.ok, false);
    assert.match(refused.lines.join('\n'), /^refused: .* is not inside /);
    assert.deepEqual(recorded.unanswered(), []);
    assert.deepEqual(recorded.unused(), []);
  });
});
