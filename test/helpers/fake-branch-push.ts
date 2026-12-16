// A fake of a repository's branch push for tests: the task tree at FAKE_COMMIT, the
// base elsewhere, no remote branch, nothing that looks like a secret, no file. A test gives only
// the members it needs to differ. The members that take a branch refuse the names the real push
// refuses, whether the test gave the member or not.

import type { BranchPush } from '../../src/engine/pull-request-actions.ts';
import { openBranchPush } from '../../src/workspace/branch-push-git.ts';
import { FAKE_COMMIT } from './fake-worktrees.ts';

const NO_BRANCH = /is no branch in foedrum\//;

// The real push, over a git that must not run: a branch it refuses is refused before git, and one
// it accepts reaches the missing URL or the git that throws, which only says it was accepted.
const real = openBranchPush({
  git: async () => {
    throw new Error('the fake of a branch push starts no git');
  },
  clone: '/fake/clone',
});

/** Throws what the real push throws for a branch outside `foedrum/`, and answers for any other. */
const refusesBranch = async (branch: string): Promise<void> => {
  try {
    await real.remoteTip(branch);
  } catch (error) {
    if (error instanceof Error && NO_BRANCH.test(error.message)) throw error;
  }
};

export const fakeBranchPush = (overrides: Partial<BranchPush> = {}): BranchPush => {
  const made: BranchPush = {
    commit: async () => FAKE_COMMIT,
    baseTip: async () => 'b'.repeat(40),
    isAncestor: async (commit, of) => commit === of,
    remoteTip: async () => undefined,
    push: async () => {},
    replace: async () => {},
    secretScan: async () => [],
    touchedFiles: async () => [],
    changedLines: async () => [],
    fileAt: async () => undefined,
    ...overrides,
  };
  return {
    ...made,
    remoteTip: async (branch, signal) => {
      await refusesBranch(branch);
      return made.remoteTip(branch, signal);
    },
    push: async (commit, branch, signal) => {
      await refusesBranch(branch);
      return made.push(commit, branch, signal);
    },
    replace: async (commit, branch, expected, signal) => {
      await refusesBranch(branch);
      return made.replace(commit, branch, expected, signal);
    },
  };
};
