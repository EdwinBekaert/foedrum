// An issue with no batch as `githubNipIssue` reads it, for tests that need no GitHub API.

import type { NipIssue } from '../../src/engine/nipper.ts';

/** An open issue `ann` wrote, read with a login of gh's that is not in `users`. */
export const written = (fields: Partial<NipIssue> = {}): NipIssue => {
  const open = {
    author: 'ann',
    state: 'open' as const,
    pullRequest: false,
    labels: [],
    labelled: [],
    renamed: [],
    edited: [],
    comments: [],
    body: 'The notice names last year.',
    login: 'brew-bot',
  };
  return { ...open, ...fields };
};
