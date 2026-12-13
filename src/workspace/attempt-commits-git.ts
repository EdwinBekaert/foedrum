// The commits an attempt made (docs/design/recipes/how-a-brewer-runs.md), the shell: git in the
// clone the attempt's worktree was added to, asked whether the commit it started at is still an
// ancestor of the attempt's branch and how many commits lie after it, and what the push's secret
// scan finds in them. Git runs only through the injected `Git`, so unit tests pass a fake one.

import type { CommitsScanned, CommitsSeen } from '../engine/brewer-runner.ts';
import { messageOf } from '../platform/errors.ts';
import { isCommitSha, noCommitSha } from '../schemas/store.ts';
import { openBranchPush } from './branch-push-git.ts';
import { inClone, isAncestorIn } from './clone-git.ts';
import { type Git, type GitResult, gitFailure } from './git.ts';

/** A merge of the batch's base the engine made, as the ledger recorded it: the base tip and the commit. */
export interface BaseMerge {
  base: string;
  merged: string;
}

/**
 * Counts the commits on `branch` in `clone` after `since`, leaving out the engine's `merges` of the
 * batch's base that lie on it and what they brought; never throws, git's failure is `uncounted`.
 */
export type CountCommits = (
  clone: string,
  branch: string,
  since: string,
  merges: readonly BaseMerge[],
  signal?: AbortSignal,
) => Promise<CommitsSeen>;

// An attempt's branch (`attemptBranch`), and a full sha, so that nothing reaches git as
// an option or a revision expression.
const ATTEMPT_BRANCH = /^foedrum\/[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*\/\d+$/;

/** Whether `branch` is an attempt's branch (`attemptBranch`). */
export const isAttemptBranch = (branch: string): boolean => ATTEMPT_BRANCH.test(branch);

/** Why `since` or `branch` must not reach git, or nothing when both may. */
const unsafe = (since: string, branch: string): string | undefined => {
  if (!isCommitSha(since)) return noCommitSha(since);
  if (!isAttemptBranch(branch)) return `${JSON.stringify(branch)} is no attempt branch`;
  return undefined;
};

/**
 * A merge is the base's when each parent after the first is, or is in, a recorded base tip, which
 * a brewer's own branch never is (docs/design/checks/red-proof.md), and its combined diff is
 * empty: a resolution of its own is the brewer's work, and counts.
 */
export const countCommits =
  (shared: Git): CountCommits =>
  async (clone, branch, since, recorded, signal) => {
    const tips = recorded.map(({ base }) => base);
    const git = inClone(shared);
    const unfit = tips.find((each) => !isCommitSha(each));
    const refused = unsafe(since, branch) ?? (unfit === undefined ? undefined : noCommitSha(unfit));
    if (refused !== undefined) return { kind: 'uncounted', reason: refused };
    const tip = `refs/heads/${branch}`;
    const options = signal === undefined ? {} : { signal };
    try {
      if (!(await isAncestorIn(shared, clone, signal)(since, tip))) return { kind: 'rewritten' };
    } catch (error) {
      return { kind: 'uncounted', reason: messageOf(error) };
    }
    const uncounted = (command: string, result: GitResult): CommitsSeen => ({
      kind: 'uncounted',
      reason: `git ${command} failed: ${gitFailure(result)}`,
    });
    const countOf = async (revisions: readonly string[]): Promise<number | CommitsSeen> => {
      const listed = await git(clone, ['rev-list', '--count', ...revisions], options);
      if (listed.code !== 0) return uncounted('rev-list', listed);
      const count = listed.stdout.trim();
      if (!/^\d+$/.test(count)) {
        return {
          kind: 'uncounted',
          reason: `git rev-list gave no count: ${JSON.stringify(count)}`,
        };
      }
      return Number(count);
    };
    const range = `${since}..${tip}`;
    // Hidden from a count, the tips' history is every commit a merge of the base brought, and the
    // merges the base holds itself are not on the attempt's line, so none is taken off twice.
    const hidden = tips.map((each) => `^${each}`);
    let merges = 0;
    if (tips.length > 0) {
      const listed = await git(
        clone,
        ['rev-list', '--merges', '--parents', range, ...hidden],
        options,
      );
      if (listed.code !== 0) return uncounted('rev-list', listed);
      for (const line of listed.stdout.split('\n').filter((each) => each !== '')) {
        const [merge = '', , ...others] = line.split(' ');
        const outside = await countOf([...others, ...hidden]);
        if (typeof outside !== 'number') return outside;
        if (outside > 0) continue;
        const combined = await git(
          clone,
          ['diff-tree', '--cc', '--no-commit-id', '--no-ext-diff', merge],
          options,
        );
        if (combined.code !== 0) return uncounted('diff-tree', combined);
        if (combined.stdout.trim() === '') merges++;
      }
    }
    const count = await countOf(merges > 0 ? [range, ...hidden] : [range]);
    return typeof count === 'number' ? { kind: 'counted', count: count - merges } : count;
  };

/** The paths an attempt's commits changed and left, or why git could not list them. */
export type PathsChanged =
  | { kind: 'listed'; paths: string[] }
  | { kind: 'unlisted'; reason: string };

/**
 * Lists the paths the commits on `branch` in `clone` after `since` changed and did not delete;
 * never throws, git's failure is `unlisted`.
 */
export type ChangedPaths = (
  clone: string,
  branch: string,
  since: string,
  signal?: AbortSignal,
) => Promise<PathsChanged>;

export const changedPaths =
  (shared: Git): ChangedPaths =>
  async (clone, branch, since, signal) => {
    const git = inClone(shared);
    const refused = unsafe(since, branch);
    if (refused !== undefined) return { kind: 'unlisted', reason: refused };
    // -z: each path whole, never quoted, whatever characters the brewer gave it.
    const args = ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=d'];
    const listed = await git(clone, [...args, since, `refs/heads/${branch}`], {
      ...(signal === undefined ? {} : { signal }),
    });
    if (listed.code !== 0) {
      return { kind: 'unlisted', reason: `git diff failed: ${gitFailure(listed)}` };
    }
    return { kind: 'listed', paths: listed.stdout.split('\0').filter((path) => path !== '') };
  };

/**
 * Scans the commits on `branch` in `clone` after `since` as the push does;
 * never throws, git's failure is `unscanned`.
 */
export type ScanCommits = (
  clone: string,
  branch: string,
  since: string,
  signal?: AbortSignal,
) => Promise<CommitsScanned>;

export const scanAttemptCommits =
  (shared: Git): ScanCommits =>
  async (clone, branch, since, signal) => {
    const refused = unsafe(since, branch);
    if (refused !== undefined) return { kind: 'unscanned', reason: refused };
    // The push's own scan, in the clone, with git reading the objects as committed.
    const push = openBranchPush({ git: shared, clone });
    try {
      const tip = await push.commit(`refs/heads/${branch}`, signal);
      return { kind: 'scanned', findings: await push.secretScan(since, tip, signal) };
    } catch (error) {
      return { kind: 'unscanned', reason: messageOf(error) };
    }
  };
