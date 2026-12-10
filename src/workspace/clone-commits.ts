// Which words of an issue's text are commits of the target repository's clone, for the secret scan of
// a claimed issue: a 40-character hexadecimal word that is one is no key (ADR 0079).

import { AS_COMMITTED } from './branch-push-git.ts';
import { aborts, gitOutput, inClone } from './clone-git.ts';
import type { Git } from './git.ts';

/**
 * Which of the 40-character hexadecimal `words` are commits of `clone`, lower-cased: only those
 * words are asked of git, never the issue's text, and as committed (no replace ref, graft or shallow
 * file of the clone hides or makes a commit). No word asks nothing.
 */
export const cloneCommits =
  (git: Git, clone: string) =>
  async (words: readonly string[], signal?: AbortSignal): Promise<ReadonlySet<string>> => {
    const commits = new Set<string>();
    if (words.length === 0) return commits;
    const checked = await gitOutput(
      inClone(git),
      clone,
      ['cat-file', '--batch-check=%(objectname) %(objecttype)'],
      { ...AS_COMMITTED, ...aborts(signal), stdin: words.map((word) => `${word}\n`).join('') },
    );
    for (const line of checked.split(/\r?\n/)) {
      const [sha, type] = line.split(' ');
      if (sha !== undefined && type === 'commit') commits.add(sha.toLowerCase());
    }
    return commits;
  };
