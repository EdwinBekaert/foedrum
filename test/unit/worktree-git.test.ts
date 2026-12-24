// git in an attempt's worktree: which options of the caller reach it, through a fake git. No process
// starts.

import assert from 'node:assert/strict';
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
