// A history of commits held in memory, answering "is this commit on the line to that one" as git's
// `merge-base --is-ancestor` does: a commit is its own ancestor, and a commit the history does not
// hold is git failing (exit 128), never an answer.

import type { Git } from '../../src/workspace/git.ts';

/** The parent of each commit, none for the root: a branch is a commit two commits name as parent. */
export type Parents = Readonly<Record<string, string | undefined>>;

/** The history of a single line, oldest commit first: each one's parent is the one before it. */
export const lineOf = (...commits: string[]): Parents =>
  Object.fromEntries(commits.map((commit, at) => [commit, commits[at - 1]]));

const reaches = (parents: Parents, from: string, to: string): boolean => {
  for (let at: string | undefined = from; at !== undefined; at = parents[at]) {
    if (at === to) return true;
  }
  return false;
};

/** Whether `commit` is an ancestor of `of`, or the same; rejects for a commit the history lacks. */
export const isAncestorOf =
  (parents: Parents) =>
  async (commit: string, of: string): Promise<boolean> => {
    for (const each of [commit, of]) {
      if (!(each in parents))
        throw new Error(`git merge-base failed: Not a valid commit name ${each}`);
    }
    return reaches(parents, of, commit);
  };

/**
 * `inner`, except that every `merge-base --is-ancestor <commit> <of>` is answered from `parents`
 * (exit 0 or 1, and 128 for a commit it lacks); `asked` lists the questions in order.
 */
export const gitOnHistory = (
  parents: Parents,
  inner: Git,
): { git: Git; asked: [commit: string, of: string][] } => {
  const asked: [string, string][] = [];
  const git: Git = (cwd, args, options) => {
    if (args[0] !== 'merge-base' || args[1] !== '--is-ancestor') return inner(cwd, args, options);
    const [commit = '', of = ''] = args.slice(2);
    asked.push([commit, of]);
    const lacking = [commit, of].find((each) => !(each in parents));
    if (lacking !== undefined) {
      return Promise.resolve({
        code: 128,
        stdout: '',
        stderr: `fatal: Not a valid commit name ${lacking}\n`,
      });
    }
    return Promise.resolve({ code: reaches(parents, of, commit) ? 0 : 1, stdout: '', stderr: '' });
  };
  return { git, asked };
};
