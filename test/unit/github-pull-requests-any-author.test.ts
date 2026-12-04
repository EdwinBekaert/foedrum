// The pull requests a branch holds, whoever opened them: the first push of a batch onto a branch an
// earlier batch left asks for them (ADR 0507); the open effect's find keeps the Brewery's own.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubPullRequests } from '../../src/github/pull-requests.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { type Answer, fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { listedPullRequest } from '../helpers/listed-pull-request.ts';

const head = 'foedrum/acme.brewery/12-1/acme.api';
const tip = 'c'.repeat(40);

const hostWith = (answers: Answer[]) => {
  const client = createGitHubClient({ exec: ghOver(fakeFetch(answers).fetch).exec });
  return githubPullRequests({
    client,
    reads: createGitHubReads(client),
    login: async () => 'brewer-bot',
  });
};

describe('githubPullRequests: find of any author (ADR 0507)', () => {
  const listed = [
    listedPullRequest({ n: 11, login: 'mallory' }),
    listedPullRequest({ n: 12, login: null, state: 'closed' }),
    listedPullRequest({ n: 13, login: 'mallory', repo: 'mallory/api' }),
    listedPullRequest({ n: 14, login: 'mallory', ref: `${head}-2` }),
  ];

  it("lists a pull request of a person from the branch in the repository itself, and one of a deleted account's, never a fork's or another branch's", async () => {
    const host = hostWith([{ status: 200, body: listed }]);
    assert.deepEqual(await host.find('acme/api', head, undefined, true), [
      { url: 'https://github.com/acme/api/pull/11', open: true, commit: tip },
      { url: 'https://github.com/acme/api/pull/12', open: false, commit: tip },
    ]);
  });

  it("lists only the Brewery's own when not asked for any author", async () => {
    const host = hostWith([{ status: 200, body: listed }]);
    assert.deepEqual(await host.find('acme/api', head), []);
  });
});
