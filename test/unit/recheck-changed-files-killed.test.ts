// Whether the list of changed files was cut comes from git's own answer, that it was stopped for
// printing too much, never from how its text ends: a stopped output can end right after a whole
// name. A fake git answers; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createChangeReads } from '../../src/brewers/attempt-changes.ts';
import { createCloneReads } from '../../src/brewers/clone-reads.ts';
import type { Git, GitResult } from '../../src/workspace/git.ts';

const SINCE = ['abcdef012345', '6789'.repeat(7)].join('');
const HEAD = ['0123456789ab', 'cdef'.repeat(7)].join('');

const changedFiles = (answer: Partial<GitResult>) => {
  const git: Git = async () => ({ code: 0, stdout: '', stderr: '', ...answer });
  const reads = createChangeReads(createCloneReads({ git, clone: (repo) => `/clones/${repo}` }));
  return reads.changedFilesFor('acme/api', SINCE, HEAD);
};

describe('changedFilesFor: an answer git was stopped for', () => {
  it('says the list was cut when the stopped output ends right after a whole name', async () => {
    const found = await changedFiles({
      code: null,
      killed: 'too-much-output',
      stdout: 'src/a.ts\0docs/b.md\0',
    });
    assert.deepEqual(found, { names: ['src/a.ts', 'docs/b.md'], cut: true });
  });

  it('says the list was cut when git was stopped before it printed any name', async () => {
    const found = await changedFiles({ code: null, killed: 'too-much-output' });
    assert.deepEqual(found, { names: [], cut: true });
  });

  it('says the list was whole when git ended with its code 0 after a last name', async () => {
    const found = await changedFiles({ stdout: 'src/a.ts\0' });
    assert.deepEqual(found, { names: ['src/a.ts'], cut: false });
  });
});
