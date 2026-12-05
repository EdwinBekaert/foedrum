// A fake checkout for the shell of scripts/affected-tests.ts (ADR 0021): git answers each command by
// its arguments and the file reads come from a map.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { OkGit, OkGitResult } from '../../src/workspace/worktree-removal-git.ts';

export const ok = (stdout: string): OkGitResult => ({ ok: true, stdout, stderr: '' });
export const z = (...paths: string[]): string => paths.map((path) => `${path}\0`).join('');

export const MERGE_BASE = 'merge-base HEAD origin/main';
export const UNTRACKED = 'ls-files -z --others --exclude-standard';
export const TYPESCRIPT = 'ls-files -z --cached --others --exclude-standard -- *.ts';
export const INTEGRATION = 'ls-files -z -- test/integration/*.test.ts';

// The checkout the script reads at `where`; a git command not in `answers` fails the test.
export const checkoutOf = (files: Record<string, string>, answers: Record<string, OkGitResult>) => {
  return async (where: string) => {
    const git: OkGit = async (at, args) => {
      assert.equal(at, where);
      const answer = answers[args.join(' ')];
      assert.ok(answer, `unexpected git ${args.join(' ')}`);
      return answer;
    };
    return {
      cwd: where,
      git,
      read: async (path: string) =>
        Object.entries(files).find(([name]) => join(where, name) === path)?.[1],
    };
  };
};
