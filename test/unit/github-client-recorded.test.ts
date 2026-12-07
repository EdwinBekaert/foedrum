// The GitHub client on what the real gh printed to its calls, recorded once against the local fake
// GitHub (test/fixtures/gh/client/): how it reads a status, headers and a body as gh prints them,
// where gh exits 1, and gh's answer when it has no login. No process starts (ADR 1620).

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createGitHubClient } from '../../src/github/client.ts';
import { ghOnRecording } from '../helpers/recorded-gh.ts';

describe('createGitHubClient on recorded gh output', () => {
  let gh: ReturnType<typeof ghOnRecording> | undefined;
  const client = (name: string, env: NodeJS.ProcessEnv = { PATH: '/usr/bin' }) => {
    gh = ghOnRecording(name);
    return createGitHubClient({ exec: gh.exec, hostname: 'github.localhost', env });
  };
  // Every call had its recorded answer, and every recorded call was made.
  // A test that checks the recording's own failures sets gh to undefined when it is done.
  afterEach(() => {
    if (gh === undefined) return;
    assert.deepEqual(gh.unanswered(), []);
    assert.deepEqual(gh.unused(), []);
    gh = undefined;
  });

  it('reads a 200 with its headers, then a 304 for its ETag, where gh exits 1', async () => {
    const github = client('etag');
    const first = await github.rest('GET', '/repos/acme/web/issues/7');
    assert.equal(first.status, 200);
    assert.deepStrictEqual(first.body, { number: 7, title: 'Brew ✓' });
    assert.equal(first.headers.get('etag'), 'W/"seven"');
    const again = await github.rest('GET', '/repos/acme/web/issues/7', undefined, undefined, {
      'if-none-match': 'W/"seven"',
    });
    assert.deepStrictEqual([again.status, again.body], [304, null]);
  });

  it('answers a 404 as an answer, and a 204 without a body', async () => {
    const github = client('not-found-and-no-content');
    const missing = await github.rest('GET', '/repos/acme/web/issues/9');
    assert.deepStrictEqual([missing.status, missing.body], [404, { message: 'Not Found' }]);
    const removed = await github.rest('DELETE', '/repos/acme/web/issues/7/labels/brewing');
    assert.deepStrictEqual([removed.status, removed.body], [204, null]);
  });

  it('sends a body on stdin, and runs gh without a token variable', async () => {
    const github = client('body-on-stdin', { PATH: '/usr/bin', GH_TOKEN: 'from-the-environment' });
    const answer = await github.rest('POST', '/repos/acme/web/issues/7/labels', {
      labels: ['--help', 'brewing'],
    });
    assert.deepStrictEqual(answer.body, { labels: ['--help', 'brewing'] });
    assert.equal(gh?.calls[0]?.options.env?.GH_TOKEN, undefined);
  });

  it("sends GraphQL to gh's endpoint, and reads data and errors where gh exits 1", async () => {
    const answer = await client('graphql').graphql('query foedrumProbe { probe }', { n: 1 });
    assert.deepStrictEqual(answer, { data: { probe: 1 }, errors: [{ message: 'partly' }] });
  });

  it('fails with the login to make when gh has none for the host', async () => {
    await assert.rejects(
      client('no-login').rest('GET', '/user'),
      /^Error: gh could not ask GitHub for GET \/user: To get started with GitHub CLI, please run: {2}gh auth login; run gh auth login --hostname github\.localhost$/,
    );
  });

  it('fails a call the recording holds no answer for, and names the recorded calls no one made', async () => {
    const github = client('etag');
    await assert.rejects(
      github.rest('GET', '/repos/acme/web/issues/8'),
      /no recorded answer to gh api .* \/repos\/acme\/web\/issues\/8$/,
    );
    assert.deepEqual(gh?.unanswered().length, 1);
    assert.match(gh?.unused().join('\n') ?? '', /if-none-match/);
    assert.equal(gh?.unused().length, 2);
    gh = undefined;
  });
});
