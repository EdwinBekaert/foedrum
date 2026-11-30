// The secret scan's list of merges, which its range depends on (ADR 0187, ADR 0496), with a fake
// git (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openBranchPush } from '../../src/workspace/branch-push-git.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';
import { mergedHistoryGit } from '../helpers/merged-history-git.ts';

const BASE = 'b'.repeat(40);
const TIP = 'c'.repeat(40);
const clone = '/work/acme.api/clone';
const ok = (stdout = ''): GitResult => ({ code: 0, stdout, stderr: '' });

describe('openBranchPush: secretScan, the list of merges', () => {
  it('refuses the commits when the list of merges passes 4 MiB, reading no log', async () => {
    const args: string[] = [];
    const git: Git = async (_cwd, call) => {
      args.push(call[0] ?? '');
      return { code: null, stdout: 'merge', stderr: '', killed: 'too-much-output' };
    };
    assert.deepEqual(await openBranchPush({ git, clone }).secretScan(BASE, TIP), [
      {
        commit: TIP,
        place: `the commits from ${BASE}`,
        kind: 'more than 4 MiB of messages or changes, past what the scan reads',
      },
    ]);
    assert.deepEqual(args, ['rev-list']);
  });

  it('refuses the commits when the second list of merges passes 4 MiB, reading no log', async () => {
    const args: string[] = [];
    let lists = 0;
    const git: Git = async (_cwd, call) => {
      args.push(call[0] ?? '');
      if (call[0] !== 'rev-list') return ok();
      lists += 1;
      return lists === 1
        ? ok(`${'d'.repeat(40)} ${'e'.repeat(40)} ${'f'.repeat(40)}\n`)
        : { code: null, stdout: 'merge', stderr: '', killed: 'too-much-output' };
    };
    assert.deepEqual(await openBranchPush({ git, clone }).secretScan(BASE, TIP), [
      {
        commit: TIP,
        place: `the commits from ${BASE}`,
        kind: 'more than 4 MiB of messages or changes, past what the scan reads',
      },
    ]);
    assert.deepEqual(args, ['rev-list', 'rev-list']);
  });

  it('leaves out no commit for a merge line that names no full sha as its last parent', async () => {
    const logs: (readonly string[])[] = [];
    const git: Git = async (_cwd, call) => {
      if (call[0] === 'rev-list') return ok(`${'d'.repeat(40)} ${'e'.repeat(40)} main\n`);
      logs.push(call);
      return ok('');
    };
    await openBranchPush({ git, clone }).secretScan(BASE, TIP);
    assert.deepEqual(logs[0]?.slice(-3), ['--end-of-options', TIP, `^${BASE}`]);
  });

  it("diffs no merge the base itself holds, listing the merges again over the range without the base's commits", async () => {
    const OWN = '1'.repeat(40);
    const MERGE = '2'.repeat(40);
    const BASE_MERGE = '3'.repeat(40);
    const THEIRS = '4'.repeat(40);
    const SIDE = '5'.repeat(40);
    // Built at run time, so no scanner takes this file for one that holds a key.
    const leaked = ['ghp', 'A1b2'.repeat(9)].join('_');
    const { git, calls, reads } = mergedHistoryGit([
      { sha: MERGE, parents: [OWN, BASE_MERGE] },
      { sha: BASE_MERGE, parents: [THEIRS, SIDE], file: 'base.txt', added: leaked, blobless: true },
      { sha: SIDE, parents: [BASE], file: 'side.txt', added: 'side', blobless: true },
      { sha: THEIRS, parents: [BASE], file: 'theirs.txt', added: 'theirs', blobless: true },
      { sha: OWN, parents: [BASE], file: 'own.txt', added: 'own' },
      { sha: BASE, parents: [] },
    ]);
    assert.deepEqual(await openBranchPush({ git, clone }).secretScan(BASE, MERGE), []);
    assert.deepEqual(
      calls.filter(({ args }) => args[0] === 'rev-list').map(({ args }) => args.slice(3)),
      [
        ['--end-of-options', MERGE, `^${BASE}`],
        ['--end-of-options', MERGE, `^${BASE}`, `^${BASE_MERGE}`, `^${SIDE}`],
      ],
    );
    assert.deepEqual(
      calls.filter(({ args }) => args[0] === 'diff').map(({ args }) => args.slice(-2)),
      [[BASE_MERGE, MERGE]],
    );
    assert.deepEqual(
      reads.filter(({ kind }) => kind === 'patches'),
      [{ kind: 'patches', shown: [OWN] }],
    );
  });
});
