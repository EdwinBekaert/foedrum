// The `open-pull-requests` input cuts the paths and patches of a pull request to 4 KiB, so its reader
// asks GitHub for the first page of a pull request's files only, however many pages GitHub says
// there are. Through a fake `fetch` that answers a first page with a link to a second; no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubOpenPullRequests } from '../../src/github/open-pull-requests.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { ghOver } from '../helpers/fake-gh.ts';

const listed = {
  number: 9,
  html_url: 'https://github.com/acme/web/pull/9',
  state: 'open',
  title: 'Title 9',
  body: 'Body 9',
  created_at: '2026-12-01T10:00:00Z',
  user: { login: 'ada' },
  head: { ref: 'feature/9', sha: 'c'.repeat(40), repo: { full_name: 'acme/web' } },
};

const file = (path: string) => ({ filename: path, status: 'modified', patch: '@@ -1 +1 @@' });

describe('githubOpenPullRequests: the files of a pull request', () => {
  it('reads the first page only, though GitHub links to a second', async () => {
    const paths: string[] = [];
    const fetch = async (input: string | URL | Request): Promise<Response> => {
      const { pathname, search } = new URL(String(input));
      paths.push(`${pathname}${search}`);
      const json = { 'content-type': 'application/json' };
      if (pathname.endsWith('/files')) {
        const second = search.includes('page=2');
        return new Response(JSON.stringify([file(second ? 'second.ts' : 'first.ts')]), {
          status: 200,
          headers: second
            ? json
            : {
                ...json,
                link: `<https://api.github.com${pathname}?per_page=10&page=2>; rel="next"`,
              },
        });
      }
      return new Response(JSON.stringify([listed]), { status: 200, headers: json });
    };
    const client = createGitHubClient({ exec: ghOver(fetch as typeof globalThis.fetch).exec });
    const read = githubOpenPullRequests(createGitHubReads(client), ['ada']);
    const [found] = await read('acme/web');
    assert.deepEqual(found?.files, [{ path: 'first.ts', patch: '@@ -1 +1 @@' }]);
    assert.equal(paths.filter((path) => path.includes('/files')).length, 1, paths.join('\n'));
  });
});
