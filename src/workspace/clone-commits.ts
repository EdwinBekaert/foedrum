// Which words of an issue's text are commits of the target repository's clone, for the secret scan of
// a claimed issue: a 40-character hexadecimal word that is one is no key (ADR 0079).

import { devNull } from 'node:os';
import { aborts, gitOutput, inClone } from './clone-git.ts';
import type { Git, GitOptions } from './git.ts';

/**
 * How the secret scan runs git: on the objects as committed, so that no replace ref,
 * graft or shallow file in the clone, which every attempt worktree shares, hides a commit or
 * changes its parents, and with no attribute file of the user's. Its flags turn off what the
 * clone's configuration could otherwise change: diff drivers, textconv, prefixes, renames, notes,
 * signatures and colour.
 */
export const AS_COMMITTED: GitOptions = {
  timeoutMs: 120_000,
  env: {
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_GRAFT_FILE: devNull,
    GIT_SHALLOW_FILE: devNull,
    // A partial clone would fetch a missing object, so a word asked of cat-file would leave.
    GIT_NO_LAZY_FETCH: '1',
  },
  config: {
    'core.attributesFile': devNull,
    'log.showRoot': 'true',
    // A graft file at /dev/null makes git print its deprecation hint ahead of every error.
    'advice.graftFileDeprecated': 'false',
    // No transport at all, whatever the git version: a lazy fetch fails here instead.
    'protocol.allow': 'never',
  },
};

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
