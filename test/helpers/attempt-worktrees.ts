// Fakes and folders for the attempt worktree manager's shell tests: a fake git that
// records every call, captured-shape git output, and temp folders made once per suite.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before } from 'node:test';
import type { AttemptRef } from '../../src/workspace/attempt-worktrees.ts';
import type { Git, GitOptions, GitResult } from '../../src/workspace/git.ts';
import { makeTempDir, type TempDir } from './temp-dir.ts';

// One temp folder per suite, a fresh subfolder per test: removing a tree per test is slow on
// Windows under the load of a full check (the budget in docs/design/testing/unit.md).
export const suiteFolders = (prefix: string): (() => string) => {
  let suite: TempDir | undefined;
  let count = 0;
  before(() => {
    suite = makeTempDir(prefix);
  });
  after(() => suite?.remove());
  return () => {
    count += 1;
    const path = join(suite?.path ?? '', String(count));
    mkdirSync(path);
    return path;
  };
};

/**
 * A clone under `folder` and the worktree `tree` beside it, whose record under the clone names it;
 * `common` is the clone's git directory, as `git rev-parse --git-common-dir` prints it.
 */
export const recordedTree = (folder: string) => {
  const clone = join(folder, 'clone');
  const common = join(clone, '.git');
  const record = join(common, 'worktrees', 'tree');
  const path = join(folder, 'tree');
  mkdirSync(record, { recursive: true });
  mkdirSync(path, { recursive: true });
  writeFileSync(join(record, 'gitdir'), `${join(path, '.git')}\n`);
  /** The options that point git at the record, which lead every call in the worktree. */
  const pinned = [`--git-dir=${record}`, `--work-tree=${path}`];
  return { clone, common, path, pinned };
};

export type Call = [cwd: string, ...args: string[]];
export type Answer = (cwd: string, args: readonly string[]) => GitResult | undefined;

export const ok = (stdout = ''): GitResult => ({ code: 0, stdout, stderr: '' });
export const failed = (stderr = 'fatal: simulated failure\n'): GitResult => ({
  code: 1,
  stdout: '',
  stderr,
});

// What git answers to `cat-file -e` of a full sha. A missing object ends with exit 1 and no words,
// unless the name has a `^{commit}` suffix: git peels the name as it reads it, so a missing object
// is a name it cannot read, and it dies with exit 128 and a fatal line.
export const catFileAnswer = (args: readonly string[], has: boolean): GitResult => {
  if (has) return ok();
  const peeled = args.find((arg) => arg.includes('^{'));
  return peeled === undefined
    ? { code: 1, stdout: '', stderr: '' }
    : { code: 128, stdout: '', stderr: `fatal: Not a valid object name ${peeled}\n` };
};

// A fake git that records every call, and its options, and answers through `answer`, or with
// success; the git directory and object format, as rev-parse names them, are `<cwd>/.git` and
// SHA-1, and init makes the git directory it names, as git would.
export const fakeGit = (answer: Answer = () => undefined) => {
  const calls: Call[] = [];
  const options: (GitOptions | undefined)[] = [];
  const git: Git = async (cwd, args, given) => {
    calls.push([cwd, ...args]);
    options.push(given);
    if (args[1] === 'init' && args[0]?.startsWith('--git-dir=')) {
      mkdirSync(args[0].slice('--git-dir='.length), { recursive: true });
    }
    if (args.includes('--show-object-format')) return ok(`${join(cwd, '.git')}\nsha1\n`);
    return answer(cwd, args) ?? ok();
  };
  return { calls, options, git };
};

// `git worktree list --porcelain -z` output for the given worktrees.
export const porcelain = (worktrees: { path: string; branch?: string }[]): string =>
  worktrees
    .map(
      ({ path, branch }) =>
        `worktree ${path}\0HEAD ${'1'.repeat(40)}\0${branch === undefined ? 'detached' : `branch refs/heads/${branch}`}\0\0`,
    )
    .join('');

export const BASE = 'b'.repeat(40);
export const TIP = 'c'.repeat(40);
export const attempt: AttemptRef = { batchId: '12-1', stepId: 'implement', attempt: 1 };
export const branch = 'foedrum/12-1/implement/1';
