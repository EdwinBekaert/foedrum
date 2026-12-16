// The open pull requests of a target repository on GitHub, for the `open-pull-requests` input: from
// synthetic answers in the shapes of GitHub's REST documentation through a fake `fetch` that
// answers by path; no network. Only the pull requests of a login in `users` are read further, and a
// refused read fails naming the repository.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubOpenPullRequests } from '../../src/github/open-pull-requests.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { ghOver } from '../helpers/fake-gh.ts';

interface Answered {
  status: number;
  body: unknown;
}

/** A `fetch` that answers a path with its route, 404 for any other, and records the paths asked. */
const routed = (routes: Record<string, Answered>) => {
  const paths: string[] = [];
  const fetch = async (input: string | URL | Request): Promise<Response> => {
    const { pathname, search } = new URL(String(input));
    paths.push(`${pathname}${search}`);
    const answer = routes[pathname] ?? { status: 404, body: { message: 'Not Found' } };
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetch: fetch as typeof globalThis.fetch, paths };
};

const listed = (
  n: number,
  {
    login = 'ada',
    created = '2026-12-01T10:00:00Z',
  }: { login?: string | null; created?: string } = {},
) => ({
  number: n,
  html_url: `https://github.com/acme/web/pull/${n}`,
  state: 'open',
  title: `Title ${n}`,
  body: `Body ${n}`,
  created_at: created,
  user: login === null ? null : { login },
  head: { ref: `feature/${n}`, sha: 'c'.repeat(40), repo: { full_name: 'acme/web' } },
});

const file = (path: string, patch?: string) => ({
  filename: path,
  status: 'modified',
  ...(patch === undefined ? {} : { patch }),
});

const readerOver = (routes: Record<string, Answered>, users: readonly string[]) => {
  const { fetch, paths } = routed(routes);
  const client = createGitHubClient({ exec: ghOver(fetch).exec });
  return { read: githubOpenPullRequests(createGitHubReads(client), users), paths };
};

const ok = (body: unknown): Answered => ({ status: 200, body });

describe('githubOpenPullRequests', () => {
  it("lists the open pull requests of a login in users, newest first, each with its text and its files' patches", async () => {
    const { read, paths } = readerOver(
      {
        '/repos/acme/web/pulls': ok([
          listed(9, { created: '2026-11-01T10:00:00Z' }),
          listed(12, { login: 'Grace', created: '2026-12-05T10:00:00Z' }),
        ]),
        '/repos/acme/web/pulls/9/files': ok([file('src/a.ts', '@@ -1 +1 @@\n-a\n+b')]),
        '/repos/acme/web/pulls/12/files': ok([
          file('src/c.ts', '@@ -2 +2 @@\n-c\n+d'),
          file('logo.png'),
        ]),
      },
      ['ada', 'grace'],
    );
    assert.deepEqual(await read('acme/web'), [
      {
        number: 12,
        url: 'https://github.com/acme/web/pull/12',
        title: 'Title 12',
        branch: 'feature/12',
        by: 'Grace',
        body: 'Body 12',
        files: [{ path: 'src/c.ts', patch: '@@ -2 +2 @@\n-c\n+d' }, { path: 'logo.png' }],
      },
      {
        number: 9,
        url: 'https://github.com/acme/web/pull/9',
        title: 'Title 9',
        branch: 'feature/9',
        by: 'ada',
        body: 'Body 9',
        files: [{ path: 'src/a.ts', patch: '@@ -1 +1 @@\n-a\n+b' }],
      },
    ]);
    assert.match(paths[0] ?? '', /^\/repos\/acme\/web\/pulls\?.*state=open/);
  });

  it('gives a pull request with no body an empty one', async () => {
    const { read } = readerOver(
      {
        '/repos/acme/web/pulls': ok([{ ...listed(9), body: null }]),
        '/repos/acme/web/pulls/9/files': ok([]),
      },
      ['ada'],
    );
    const [found] = await read('acme/web');
    assert.equal(found?.body, '');
    assert.deepEqual(found?.files, []);
  });

  it('leaves out the pull requests of anyone else, and never reads their files', async () => {
    const { read, paths } = readerOver(
      {
        '/repos/acme/web/pulls': ok([
          listed(9, { login: 'mallory' }),
          listed(10, { login: null }),
          listed(11),
        ]),
        '/repos/acme/web/pulls/9/files': ok([file('stranger.ts', 'x')]),
        '/repos/acme/web/pulls/10/files': ok([file('ghost.ts', 'x')]),
        '/repos/acme/web/pulls/11/files': ok([file('mine.ts', 'x')]),
      },
      ['ADA'],
    );
    assert.deepEqual(
      (await read('acme/web')).map(({ number }) => number),
      [11],
    );
    assert.equal(
      paths.some((path) => path.startsWith('/repos/acme/web/pulls/11/files')),
      true,
      paths.join('\n'),
    );
    assert.equal(
      paths.some((path) => /\/pulls\/(9|10)\//.test(path)),
      false,
      paths.join('\n'),
    );
  });

  it('lists none, and reads no files, when users is empty', async () => {
    const { read, paths } = readerOver(
      { '/repos/acme/web/pulls': ok([listed(9)]), '/repos/acme/web/pulls/9/files': ok([]) },
      [],
    );
    assert.deepEqual(await read('acme/web'), []);
    assert.equal(
      paths.some((path) => path.includes('/files')),
      false,
    );
  });

  it('fails, naming the repository and what GitHub said, when the list cannot be read', async () => {
    const { read } = readerOver(
      { '/repos/acme/web/pulls': { status: 404, body: { message: 'Not Found' } } },
      ['ada'],
    );
    await assert.rejects(read('acme/web'), /GitHub answered 404 .*acme\/web.*: Not Found/);
  });

  it('fails, naming the repository, when the files of a pull request cannot be read', async () => {
    const { read } = readerOver(
      {
        '/repos/acme/web/pulls': ok([listed(9)]),
        '/repos/acme/web/pulls/9/files': { status: 500, body: { message: 'Server Error' } },
      },
      ['ada'],
    );
    await assert.rejects(read('acme/web'), /GitHub answered 500 .*acme\/web/);
  });
});
