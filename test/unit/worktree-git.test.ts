// git in an attempt's worktree: which common git directory it reads, as a fake git picks one the way
// git does (gitrepository-layout: GIT_COMMON_DIR when it is set, otherwise the record's commondir
// file). No process starts.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import type { Git, GitOptions } from '../../src/workspace/git.ts';
import { inWorktree } from '../../src/workspace/worktree-git.ts';
import { recordedTree, suiteFolders } from '../helpers/attempt-worktrees.ts';

describe('inWorktree: the options of a call in an attempt’s worktree', () => {
  const nextFolder = suiteFolders('worktree-git-options');

  it('reach git as the caller gave them, its environment and configuration beside the engine’s', async () => {
    const tree = recordedTree(nextFolder());
    const seen: (GitOptions | undefined)[] = [];
    const git: Git = async (_cwd, args, options) => {
      if (args.includes('--git-common-dir')) {
        return { code: 0, stdout: `${tree.common}\n`, stderr: '' };
      }
      seen.push(options);
      return { code: 0, stdout: '', stderr: '' };
    };
    const { signal } = new AbortController();
    await inWorktree({ git, clone: tree.clone })(tree.path, ['status'], {
      signal,
      timeoutMs: 1234,
      stdin: 'paths',
      env: { GIT_INDEX_FILE: 'index-of-the-call' },
      config: { 'merge.renames': 'false' },
    });
    const [options] = seen;
    assert.equal(seen.length, 1);
    assert.equal(options?.signal, signal);
    assert.equal(options?.timeoutMs, 1234);
    assert.equal(options?.stdin, 'paths');
    assert.equal(options?.env?.GIT_INDEX_FILE, 'index-of-the-call');
    assert.equal(options?.config?.['merge.renames'], 'false');
    assert.equal(options?.config?.['core.fsmonitor'], 'false');
  });
});

describe('inWorktree: the common git directory git reads in an attempt’s worktree', () => {
  const nextFolder = suiteFolders('worktree-git');

  /** A git whose answer in a worktree is the common directory it reads. */
  const readingGit = (common: string): Git => {
    return async (_cwd, args, options) => {
      if (args.includes('--git-common-dir')) return { code: 0, stdout: `${common}\n`, stderr: '' };
      const record = (args[0] ?? '').slice('--git-dir='.length);
      const named = options?.env?.GIT_COMMON_DIR;
      const read = named ?? resolve(record, readFileSync(join(record, 'commondir'), 'utf8').trim());
      return { code: 0, stdout: read, stderr: '' };
    };
  };

  /** The common directory git reads in the worktree of `tree`. */
  const readIn = async (tree: { clone: string; common: string; path: string }) => {
    const local = inWorktree({ git: readingGit(tree.common), clone: tree.clone });
    return (await local(tree.path, ['status'])).stdout;
  };

  /** A record under `common` of the worktree `path`, whose commondir file names `other`. */
  const writeRecord = (common: string, name: string, path: string, other: string): void => {
    const record = join(common, 'worktrees', name);
    mkdirSync(record, { recursive: true });
    writeFileSync(join(record, 'gitdir'), `${join(path, '.git')}\n`);
    writeFileSync(join(record, 'commondir'), `${other}\n`);
  };

  it('is the clone’s when the record’s commondir names another directory', async () => {
    const folder = nextFolder();
    const tree = recordedTree(folder);
    writeRecord(tree.common, 'tree', tree.path, join(folder, 'other'));
    assert.equal(await readIn(tree), tree.common);
  });

  it('is the clone’s when a second record names the same folder', async () => {
    const folder = nextFolder();
    const tree = recordedTree(folder);
    writeRecord(tree.common, 'tree', tree.path, '../..');
    // Listed before the first one, so it is the record git is pointed at.
    writeRecord(tree.common, 'a-tree', tree.path, join(folder, 'other'));
    assert.equal(await readIn(tree), tree.common);
  });
});
