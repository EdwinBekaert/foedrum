// `foedrum rewind <issue> <step> owner/name=<commit>`: each commit a person typed, short or full,
// resolved to its full sha in that repository's clone before the rewind is recorded.

import { standsText } from '../engine/barkeeper.ts';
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
 * clone, without those on the base's own first-parent line, which a rebase put there; none when the
 * line to `to` does not pass `from`. The reason when git cannot tell.
 */
export const firstParentLine = async (
  repo: string,
  from: string,
  to: string,
  sources: LineSources,
): ReturnType<ReadLine> => {
  const found = cloneFor(repo, sources);
  if ('refused' in found) return found;
  const base = sources.baseOf(repo);
  if (base === undefined) {
    return { refused: `${repo} has no base: the Brewery's files do not name it` };
  }
  const read = async (...args: string[]): Promise<string[] | { refused: string }> => {
    const result = await sources.git(found.clone, ['rev-list', '--first-parent', ...args], {
      timeoutMs: 10_000,
    });
    return result.code === 0
      ? result.stdout.split(/\r?\n/).filter((line) => line !== '')
      : { refused: `${repo}: git could not read the line to ${to}: ${gitFailure(result)}` };
  };
  const range = `${from}..${to}`;
  // rev-list lists what `from` does not reach, also when the line never passes `from`: only the
  // first parent of the oldest commit tells.
  const whole = await read('--parents', '--end-of-options', range);
  if ('refused' in whole) return whole;
  if (whole.at(-1)?.split(' ')[1] !== from) return [];
  // The base's first parents alone, so commits a merge brought into the base stay the batch's.
  return read('--exclude-first-parent-only', '--end-of-options', range, `^${base}`);
};

/**
 * Why a commit of `commits` is not one the Barkeeper may rewind `batch` to, or undefined: each must
 * be one an attempt of the batch started from, or one on the first-parent line from there to its
 * tip, the tip too, since an attempt can leave its branch at a commit of the base. A proof's attempt
 * starts where an earlier batch did, so it gives none.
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
    if (own.some(({ from }) => from === commit)) continue;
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

/**
 * Why `commits` may not hold the work a person's decision held, or undefined: `held` is the commit
 * each repository's work had reached when `said` happened, and `commits` must name each such
 * repository with that commit or one after it on the first-parent line.
 */
export const commitLacking = async (
  decided: { said: string; held: Readonly<Record<string, string>> } | undefined,
  commits: readonly RewindCommit[],
  lineOf: ReadLine,
): Promise<string | undefined> => {
  if (decided === undefined) return undefined;
  const stands = standsText(decided.said, 'rewind past it');
  // `held` is keyed in lower case.
  const named = new Set(commits.map(([repo]) => repo.toLowerCase()));
  const left = Object.keys(decided.held).find((repo) => !named.has(repo));
  if (left !== undefined) {
    return `${left}: the rewind names no commit for the work the batch held there; ${stands}`;
  }
  for (const [repo, commit] of commits) {
    const held = decided.held[repo.toLowerCase()];
    if (held === undefined || held === commit) continue;
    const line = await lineOf(repo, held, commit);
    if (!('refused' in line) && line.includes(commit)) continue;
    const why =
      'refused' in line ? line.refused : `${repo}: ${commit} lacks work the batch held then`;
    return `${why}; ${stands}`;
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
