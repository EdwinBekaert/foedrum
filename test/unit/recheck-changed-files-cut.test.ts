// The names of the files changed since the last stocktake are read with a cap on git's output (ADR
// 1881a): a range of very many paths gives the start of the list and says it was cut, never an
// error that fails every Stocktaker. A fake git answers; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createChangeReads } from '../../src/brewers/attempt-changes.ts';
import { createCloneReads } from '../../src/brewers/clone-reads.ts';
import { changedFilesText } from '../../src/engine/recheck-input.ts';
import type { Git, GitOptions, GitResult } from '../../src/workspace/git.ts';

const SINCE = ['abcdef012345', '6789'.repeat(7)].join('');
const HEAD = ['0123456789ab', 'cdef'.repeat(7)].join('');

/** What `answer` makes of the one diff asked, and the options that diff was given. */
const changedFiles = (answer: Partial<GitResult>) => {
  const asked: (GitOptions | undefined)[] = [];
  const git: Git = async (_cwd, _args, options) => {
    asked.push(options);
    return { code: 0, stdout: '', stderr: '', ...answer };
  };
  const reads = createChangeReads(createCloneReads({ git, clone: (repo) => `/clones/${repo}` }));
  return { asked, read: () => reads.changedFilesFor('acme/api', SINCE, HEAD) };
};

describe('changedFilesFor: git printing more than the cap (ADR 1881a)', () => {
  it('asks git for at most a megabyte of names, and keeps what it printed when it was stopped', async () => {
    const { asked, read } = changedFiles({ code: null, killed: 'too-much-output' });
    await read();
    assert.equal(asked[0]?.maxOutputBytes, 1024 * 1024);
  });

  it('gives the whole names git printed before it was stopped, and says the list was cut', async () => {
    const { read } = changedFiles({
      code: null,
      killed: 'too-much-output',
      stdout: 'src/a.ts\0docs/b.md\0src/c',
    });
    assert.deepEqual(await read(), { names: ['src/a.ts', 'docs/b.md'], cut: true });
  });

  it('gives every name and no cut when git printed all of them', async () => {
    const { read } = changedFiles({ stdout: 'src/a.ts\0docs/b.md\0' });
    assert.deepEqual(await read(), { names: ['src/a.ts', 'docs/b.md'], cut: false });
  });

  it('gives no name and no cut when no file changed', async () => {
    const { read } = changedFiles({});
    assert.deepEqual(await read(), { names: [], cut: false });
  });

  it('still fails when git fails for another reason than too much output', async () => {
    const { read } = changedFiles({ code: 128, stderr: 'fatal: bad object\n' });
    await assert.rejects(
      read(),
      /the files changed since commit .* were not read.*fatal: bad object/,
    );
  });
});

describe('changedFilesText: a list git cut (ADR 1881a)', () => {
  it('says more files changed than it lists, after the names it has', () => {
    assert.equal(
      changedFilesText(['src/a.ts', 'docs/b.md'], true),
      'src/a.ts\ndocs/b.md\nMore changed files, past what git printed, are not listed.',
    );
  });

  it('does not say no file changed when git printed no whole name before it was cut', () => {
    assert.equal(
      changedFilesText([], true),
      'More changed files, past what git printed, are not listed.',
    );
  });
});
