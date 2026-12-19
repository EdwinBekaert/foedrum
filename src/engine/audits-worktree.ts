// The audits branch's worktree, shared by every stocktake of one process.

import type { LearningWorktree } from './learning-pull-requests.ts';

/**
 * `worktree` with the worktree of `branch` used by one caller at a time. Every `open` builds that
 * worktree again, so a second open between another caller's write and commit would remove the
 * file written and the commit would stage nothing. The branch is held from its `open` until the
 * `commit` of its path ends, or a `read` that keeps nothing does, or a `read` or `write` of it
 * fails; a caller opens, then reads, or writes and commits after a `read` that keeps it, with
 * nothing between that waits on another caller. Every other branch passes through.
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
    async read(path, file, signal, keep) {
      let text: string | undefined;
      try {
        text = await worktree.read(path, file, signal);
      } catch (error) {
        drop(path);
        throw error;
      }
      if (keep !== true) drop(path);
      return text;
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
