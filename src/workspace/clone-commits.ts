// Which words of an issue's text are commits of the target repository's clone, for the secret scan of
// a claimed issue: a 40-character hexadecimal word that is one is no key (ADR 0079).

import type { Git } from './git.ts';

/**
 * Which of the 40-character hexadecimal `words` are commits of `clone`, lower-cased: only those
 * words are asked of git, never the issue's text, and as committed (no replace ref, graft or shallow
 * file of the clone hides or makes a commit). No word asks nothing.
 */
export const cloneCommits =
  (_git: Git, _clone: string) =>
  async (_words: readonly string[], _signal?: AbortSignal): Promise<ReadonlySet<string>> => {
    throw new Error('not implemented');
  };
