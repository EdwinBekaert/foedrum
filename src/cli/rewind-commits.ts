// `foedrum rewind <issue> <step> owner/name=<commit>`: each commit a person typed, short or full,
// resolved to its full sha in that repository's clone before the rewind is recorded.

import type { Batch } from '../engine/fold.ts';
import { ranIn } from '../engine/ran-in.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { type Git, gitFailure } from '../workspace/git.ts';

/** A repository and the commit typed for it: at least 7 hex characters, or a full sha. */
export type RewindCommit = readonly [repo: string, commit: string];

/** Each repository with its full sha, or why the rewind is refused and nothing is recorded. */
export type ResolvedCommits = { commits: [repo: string, sha: string][] } | { refused: string };

interface RewindCommitSources {
  git: Git;
  /** The clone of `repo` as serve finds it; undefined when the Brewery's files do not name it. */
  cloneOf: (repo: string) => string | undefined;
  /** Whether a clone is there on disk. */
  exists: (path: string) => boolean;
}

/** What reading a first-parent line needs beside the clone. */
interface LineSources extends RewindCommitSources {
  /** The ref of `repo`'s base in its clone; undefined when the Brewery's files do not name it. */
  baseOf: (repo: string) => string | undefined;
}

/** The clone of `repo`, or why there is none to run git in. */
const cloneFor = (
  repo: string,
  { cloneOf, exists }: RewindCommitSources,
): { clone: string } | { refused: string } => {
  const clone = cloneOf(repo);
  if (clone === undefined) {
    return { refused: `${repo} has no clone: the Brewery's files do not name it` };
  }
  return exists(clone) ? { clone } : { refused: `${repo} has no clone here yet` };
};

/** Reads a first-parent line, as `firstParentLine` does once it has its sources. */
export type ReadLine = (
  repo: string,
  from: string,
  to: string,
) => Promise<readonly string[] | { refused: string }>;

/**
 * The commits after `from` up to and including `to` on the first-parent line of `repo`, read in its
 * clone; the reason when git cannot tell.
 */
export const firstParentLine = async (
  repo: string,
  from: string,
  to: string,
  sources: LineSources,
): ReturnType<ReadLine> => {
  const found = cloneFor(repo, sources);
  if ('refused' in found) return found;
  const args = ['rev-list', '--first-parent', '--end-of-options', `${from}..${to}`];
  const result = await sources.git(found.clone, args, { timeoutMs: 10_000 });
  if (result.code !== 0) {
    return { refused: `${repo}: git could not read the line to ${to}: ${gitFailure(result)}` };
  }
  return result.stdout.split(/\s+/).filter((commit) => commit !== '');
};

/**
 * Why a commit of `commits` is not one the Barkeeper may rewind `batch` to, or undefined: each must
 * be one an attempt of the batch started from, or one on the first-parent line from there to its
 * tip. A proof's attempt starts where an earlier batch did, so it gives none.
 */
export const commitOffBatch = async (
  batch: Batch,
  commits: readonly RewindCommit[],
  lineOf: ReadLine,
): Promise<string | undefined> => {
  const runs = [...batch.steps.values()].flatMap((step) =>
    [...step.attempts.values()].flatMap((attempt) => {
      if (attempt.phase === 'scheduled' || attempt.proof !== undefined) return [];
      const tip = attempt.phase === 'finished' ? attempt.tip : undefined;
      const { checkouts = [] } = attempt;
      const read = checkouts.map(({ repo, commit }) => ({ repo, from: commit, tip: undefined }));
      // A resumed attempt commits in the worktree of the session it continues.
      const worktree = ranIn(step, attempt)?.worktree;
      return worktree === undefined
        ? read
        : [...read, { repo: worktree.repo, from: worktree.commit, tip }];
    }),
  );
  next: for (const [repo, commit] of commits) {
    const own = runs.filter((run) => sameRepo(run.repo, repo));
    if (own.some(({ from, tip }) => from === commit || tip === commit)) continue;
    for (const { from, tip } of own) {
      if (tip === undefined) continue;
      const line = await lineOf(repo, from, tip);
      if ('refused' in line) return line.refused;
      if (line.includes(commit)) continue next;
    }
    return `${repo}: ${commit} is no commit of this batch's attempts, where the Barkeeper's rewind may go`;
  }
  return undefined;
};

/** Resolves each commit in its repository's clone; the first one git cannot resolve refuses all. */
export const resolveRewindCommits = async (
  commits: readonly RewindCommit[],
  sources: RewindCommitSources,
): Promise<ResolvedCommits> => {
  const { git } = sources;
  const resolved: [string, string][] = [];
  for (const [repo, commit] of commits) {
    const found = cloneFor(repo, sources);
    if ('refused' in found) return found;
    const { clone } = found;
    // After --end-of-options, so a commit never reads as an option (as doctor's map reads a base).
    const args = ['rev-parse', '--verify', '--end-of-options', `${commit}^{commit}`];
    const result = await git(clone, args, { timeoutMs: 10_000 });
    // A git that was stopped is not said to have found no such commit.
    if (result.killed !== undefined) {
      return { refused: `${repo}: git could not resolve ${commit}: ${gitFailure(result)}` };
    }
    const sha = result.stdout.trim();
    if (result.code !== 0) {
      return {
        refused: `${repo}: ${commit} is not a commit of its clone: ${gitFailure(result)}`,
      };
    }
    if (sha === '') return { refused: `${repo}: git printed no sha for ${commit}` };
    resolved.push([repo, sha]);
  }
  return { commits: resolved };
};
