// The audits branch's worktree, shared by every stocktake of one process.

import type { LearningWorktree } from './learning-pull-requests.ts';

/**
 * `worktree` with the worktree of `branch` used by one caller at a time. Every `open` builds that
 * worktree again, so a second open between another caller's write and commit would remove the
 * file written and the commit would stage nothing. The branch is held from its `open` until the
 * `read` or `commit` of its path ends, or a `write` of it fails; a caller opens, then reads, or
 * writes and commits, with nothing between that waits. Every other branch passes through.
 */
export const oneCallerAt = (worktree: LearningWorktree, branch: string): LearningWorktree => {
  // Settles when the caller before releases the branch.
  let free: Promise<void> = Promise.resolve();
  let release: (() => void) | undefined;
  let held: string | undefined;
  const drop = (path: string): void => {
    if (path !== held) return;
    held = undefined;
    release?.();
  };
  return {
    async open(name, signal) {
      if (name !== branch) return worktree.open(name, signal);
      const before = free;
      let done = (): void => {};
      free = new Promise<void>((resolve) => {
        done = resolve;
      });
      await before;
      try {
        const path = await worktree.open(name, signal);
        held = path;
        release = done;
        return path;
      } catch (error) {
        done();
        throw error;
      }
    },
    async write(path, files, signal) {
      try {
        await worktree.write(path, files, signal);
      } catch (error) {
        drop(path);
        throw error;
      }
    },
    async read(path, file, signal) {
      try {
        return await worktree.read(path, file, signal);
      } finally {
        drop(path);
      }
    },
    async commit(path, message, signal) {
      try {
        return await worktree.commit(path, message, signal);
      } finally {
        drop(path);
      }
    },
  };
};
