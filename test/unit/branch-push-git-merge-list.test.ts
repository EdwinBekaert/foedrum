// The secret scan's list of merges, which its range depends on (ADR 0187, ADR 0496), with a fake
// git (ADR 0021).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openBranchPush } from '../../src/workspace/branch-push-git.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';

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
});
