// The commits an attempt made (docs/design/recipes/how-a-brewer-runs.md), the shell: git in the
// clone the attempt's worktree was added to, asked whether the commit it started at is still an
// ancestor of the attempt's branch and how many commits lie after it, and what the push's secret
// scan finds in them. Git runs only through the injected `Git`, so unit tests pass a fake one.

import type { CommitsScanned, CommitsSeen } from '../engine/brewer-runner.ts';
import { scanAttribution } from '../formats/commit-scan.ts';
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
 * A merge is the base's only when the ledger recorded it: its commit says so, never its parents or
 * its resolution, which a brewer's own merge of the same tip shares.
 */
export const countCommits =
  (shared: Git): CountCommits =>
  async (clone, branch, since, recorded, signal) => {
    const git = inClone(shared);
    const unfit = recorded
      .flatMap(({ base, merged }) => [base, merged])
      .find((each) => !isCommitSha(each));
    const refused = unsafe(since, branch) ?? (unfit === undefined ? undefined : noCommitSha(unfit));
    if (refused !== undefined) return { kind: 'uncounted', reason: refused };
    const tip = `refs/heads/${branch}`;
    const options = signal === undefined ? {} : { signal };
    try {
      if (!(await isAncestorIn(shared, clone, signal)(since, tip))) return { kind: 'rewritten' };
    } catch (error) {
      return { kind: 'uncounted', reason: messageOf(error) };
    }
    const uncounted = (result: GitResult): CommitsSeen => ({
      kind: 'uncounted',
      reason: `git rev-list failed: ${gitFailure(result)}`,
    });
    // The revisions go through stdin: a base that grew by hundreds of commits passes the length a
    // command line may have on Windows.
    const countOf = async (revisions: readonly string[]): Promise<number | CommitsSeen> => {
      const listed =
        revisions.length === 1
          ? await git(clone, ['rev-list', '--count', ...revisions], options)
          : await git(clone, ['rev-list', '--count', '--stdin'], {
              ...options,
              stdin: `${revisions.join('\n')}\n`,
            });
      if (listed.code !== 0) return uncounted(listed);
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
    // A recorded merge counts only where it lies on the line after the start: another attempt's
    // merge, or one before the start, hides nothing.
    let left = new Set<string>();
    const tips = new Set<string>();
    if (recorded.length > 0) {
      const listed = await git(clone, ['rev-list', '--merges', range], options);
      if (listed.code !== 0) return uncounted(listed);
      const onLine = new Set(listed.stdout.split('\n'));
      const found = recorded.filter(({ merged }) => onLine.has(merged));
      left = new Set(found.map(({ merged }) => merged));
      // A tip's history is every commit its merge brought; the merge itself is taken off after.
      for (const { base } of found) tips.add(base);
    }
    const count = await countOf([range, ...[...tips].map((each) => `^${each}`)]);
    return typeof count === 'number' ? { kind: 'counted', count: count - left.size } : count;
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
    // The push's own scan, in the clone, with git reading the objects as committed. It reads the
    // messages for a tool's attribution too, which only an attempt's commits can still lose.
    const push = openBranchPush({ git: shared, clone, alsoInMessages: scanAttribution });
    try {
      const tip = await push.commit(`refs/heads/${branch}`, signal);
      return { kind: 'scanned', findings: await push.secretScan(since, tip, signal) };
    } catch (error) {
      return { kind: 'unscanned', reason: messageOf(error) };
    }
  };
