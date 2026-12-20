// The attempt plans' git in a repository's clone: its calls, the answers it keeps about a range
// of full shas, and whether one commit is on the line to another.

import { DEFAULT_MAX_OUTPUT_BYTES } from '../platform/processes.ts';
import { ancestryIn, inClone, isAncestorIn } from '../workspace/clone-git.ts';
import type { GitOptions } from '../workspace/git.ts';
import type { AttemptPlansOptions } from './attempt-plans-options.ts';
import type { RuleSource } from './house-yeast.ts';

/** How many ranges of full shas a driver's plans keep the git answers of. */
const MAX_KEPT_RANGES = 8;

/** git's answer about a range; `cut` when git was stopped for printing past its limit. */
export interface GitAnswer {
  stdout: string;
  cut: boolean;
}

/**
 * The NUL-ended fields of git's `-z` output: what follows the last NUL is empty or, in a cut
 * answer, the start of a name.
 */
export const endedFields = (stdout: string): string[] => stdout.split('\0').slice(0, -1);

/**
 * The answers git gave about one range: the change's log and diff, its files with their statuses,
 * the names of the files a stocktake's recheck lists, the rules at its start.
 */
interface RangeReads {
  change?: Promise<[string, GitAnswer]>;
  files?: Promise<GitAnswer>;
  names?: Promise<GitAnswer>;
  rules?: Promise<RuleSource[]>;
}

export function createCloneReads(options: Pick<AttemptPlansOptions, 'git' | 'clone'>) {
  /**
   * git in the clone of `repo`, never by discovery in a worktree, with no hook, external diff or
   * textconv a brewer could have planted there: its stdout, or an error that starts with `why` and
   * names the call. With `keepCut`, the start of an output git
   * was stopped for past its limit.
   */
  const gitIn = (repo: string, why: string) => {
    const read = gitCutIn(repo, why);
    return async (
      args: readonly string[],
      more?: GitOptions & { keepCut?: boolean },
    ): Promise<string> => (await read(args, more)).stdout;
  };

  /**
   * As `gitIn`, with whether git was stopped for printing past its limit: only git's own answer
   * says so, since a stopped output can end where a whole one would.
   */
  const gitCutIn = (repo: string, why: string) => {
    if (options.git === undefined) throw new Error(`${why}: no git was given`);
    const git = inClone(options.git);
    const clone = options.clone(repo);
    return async (
      args: readonly string[],
      { keepCut = false, ...more }: GitOptions & { keepCut?: boolean } = {},
    ): Promise<GitAnswer> => {
      const result = await git(clone, args, more);
      if (result.code === 0) return { stdout: result.stdout, cut: false };
      if (keepCut && result.killed === 'too-much-output') {
        return { stdout: result.stdout, cut: true };
      }
      const [said = ''] = result.stderr.trim().split('\n');
      throw new Error(`${why}: git ${args.join(' ')} exited with code ${result.code}: ${said}`);
    };
  };

  /**
   * What git answered about a range of full shas, kept so a group's Tasters at one tip read it once:
   * the answer of a question that names only full shas never changes, so no commit, ref or clone
   * state can make a kept one stale. The ranges last used stay, up to the bound; a read that failed
   * is not kept, so the next plan asks again. See docs/design/engine/git-use.md.
   */
  const reads = new Map<string, RangeReads>();
  const remembered = <Q extends keyof RangeReads>(
    repo: string,
    shas: readonly string[],
    question: Q,
    read: () => Required<RangeReads>[Q],
  ): Required<RangeReads>[Q] => {
    // A repository is named in any case, as `sameRepo` reads it; a sha and a name never hold the separator.
    const key = [repo.toLowerCase(), ...shas].join('\0');
    const kept: RangeReads = reads.get(key) ?? {};
    // Last used last, so the ranges the map drops are the first it holds.
    reads.delete(key);
    reads.set(key, kept);
    for (const oldest of reads.keys()) {
      if (reads.size <= MAX_KEPT_RANGES) break;
      reads.delete(oldest);
    }
    const found = kept[question];
    if (found !== undefined) return found as Required<RangeReads>[Q];
    const asked = read();
    kept[question] = asked;
    asked.catch(() => delete kept[question]);
    return asked;
  };

  /**
   * The status and name of each file that differs between the full shas `since` and `head`, NUL
   * after each, with renames paired as a diff pairs them: one read for the change's list and the
   * house-yeast rules. `cut` when git was stopped for its output limit.
   */
  const fileStatuses = (repo: string, since: string, head: string, why: string) =>
    remembered(repo, [since, head], 'files', () =>
      gitCutIn(repo, why)(
        [
          '-c',
          'core.quotePath=false',
          'diff',
          '--name-status',
          '-z',
          '--no-color',
          '--no-ext-diff',
          since,
          head,
        ],
        { maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES, keepCut: true },
      ),
    );

  /** Whether a commit is on the line to another in the clone of `repo`; throws when git cannot say. */
  const isAncestor =
    (repo: string) =>
    async (commit: string, of: string): Promise<boolean> => {
      if (options.git === undefined) throw new Error('the base the batch merged: no git');
      return isAncestorIn(options.git, options.clone(repo))(commit, of);
    };

  /**
   * Why commit `ancestor` is not on the line to `head` in the clone of `repo`: `off` when git says
   * it is not, or that git failed; undefined when it is.
   */
  const offLine = async (
    repo: string,
    ancestor: string,
    head: string,
    off: string,
  ): Promise<string | undefined> => {
    if (options.git === undefined) throw new Error('the change since the round before: no git');
    const answer = await ancestryIn(options.git, options.clone(repo))(ancestor, head);
    // Exit 1 alone says it is not an ancestor; any other end is git's failure.
    if (typeof answer === 'boolean') return answer ? undefined : off;
    const { code, killed } = answer;
    return killed === undefined
      ? `git merge-base exited with code ${code}`
      : `git merge-base was killed (${killed})`;
  };

  return { gitIn, gitCutIn, remembered, fileStatuses, isAncestor, offLine };
}
