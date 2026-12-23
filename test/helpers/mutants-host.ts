// The code host of the mutants effects as `serve` wires it: the Brewery's marks on a fake GitHub
// API, with the issues a test puts in `acme/web`, and the pull request's comments in memory. No
// process starts and nothing reaches the network.

import type { MutantsCapHost } from '../../src/engine/mutants-cap.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubIssueMarks } from '../../src/github/marks.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { ghOver } from './fake-gh.ts';
import { type FakeApiIssue, fakeGitHubApi } from './fake-github-api.ts';

/** The marker of the one open leftovers issue of a repository. */
export const LEFTOVERS_ISSUE = '<!-- foedrum:leftovers-issue -->';

/** The marker a mutants issue carries, which the leftovers issue took over from. */
export const MUTANTS_ISSUE = '<!-- foedrum:mutants-issue -->';

/** The answers that are lost once, each after GitHub did what was asked. */
export interface Lost {
  /** Opening an issue. */
  issue?: boolean;
  /** Changing an issue. */
  update?: boolean;
  /** Posting a comment on the pull request. */
  comment?: boolean;
}

export const mutantsHost = ({
  issues = [],
  lost = {},
}: {
  issues?: FakeApiIssue[];
  lost?: Lost;
} = {}) => {
  const api = fakeGitHubApi({
    login: 'ann',
    issues: { 'acme/web': [...issues] },
    // An edit through the API comes after the order of a test's batch, as a write does on GitHub.
    clock: () => new Date('2026-12-20T09:00:00.000Z'),
  });
  const pending = { ...lost };
  const losing = (kind: keyof Lost): void => {
    if (pending[kind] !== true) return;
    pending[kind] = false;
    throw new Error('killed before the answer came');
  };
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const answered = await api.fetch(input, init);
    const method = init?.method ?? 'GET';
    const { pathname } = new URL(String(input));
    if (method === 'POST' && /\/issues$/.test(pathname)) losing('issue');
    if (method === 'PATCH' && /\/issues\/\d+$/.test(pathname)) losing('update');
    return answered;
  };
  const client = createGitHubClient({
    exec: ghOver(fetch as typeof globalThis.fetch).exec,
    env: {},
  });
  const marks = githubIssueMarks({ client, reads: createGitHubReads(client), login: 'ann' });
  const comments: { repo: string; number: number; body: string }[] = [];
  const host: MutantsCapHost = {
    ...marks,
    find: async (repo, number, marker) => {
      const at = comments.findIndex(
        (each) => each.repo === repo && each.number === number && each.body.endsWith(marker),
      );
      return at < 0 ? undefined : { id: 900 + at, body: comments[at]?.body ?? '' };
    },
    create: async (repo, number, body) => {
      comments.push({ repo, number, body });
      losing('comment');
      return 899 + comments.length;
    },
  };
  return {
    host,
    api,
    comments,
    /** The issues of every repository as they are now, those opened through the API included. */
    issues: (): FakeApiIssue[] => Object.values(api.issues).flat(),
  };
};
