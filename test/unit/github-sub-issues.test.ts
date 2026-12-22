// The Brewery's sub-issues and "blocked by" links on GitHub, against the fake GitHub API, which
// answers as docs/design/intake/trackers.md records GitHub does, and a canned `fetch` for what each
// request sends; no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SubIssues } from '../../src/engine/sub-issues.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubSubIssues } from '../../src/github/sub-issues.ts';
import { fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { type FakeApiIssue, fakeGitHubApi, idOf } from '../helpers/fake-github-api.ts';

const brewery = 'acme/brewery';
const login = 'foedrum-bot';
const marker = '<!-- foedrum:["7-1","plan.api.issue"] -->';

const onFake = (issues: FakeApiIssue[] = []) => {
  const api = fakeGitHubApi({ login, issues: { [brewery]: issues } });
  const client = createGitHubClient({ exec: ghOver(api.fetch).exec });
  const subIssues: SubIssues = githubSubIssues({ client, brewery, login });
  return { api, subIssues };
};

// A new one each time: the fake records links on the issue it is given.
const order = (): FakeApiIssue => ({
  number: 7,
  labels: ['recipe:mash'],
  author: 'alice',
  title: 'Order',
});

describe('githubSubIssues', () => {
  it('opens an issue with its labels and reads its id', async () => {
    const { api, subIssues } = onFake([order()]);
    const opened = await subIssues.openIssue('Add the API', `Body\n\n${marker}`, [
      'recipe:nip',
      'needs-refinement',
    ]);
    assert.deepStrictEqual(opened, { number: 8, id: idOf(8) });
    const made = api.issue(brewery, 8);
    assert.deepStrictEqual(made?.labels, ['recipe:nip', 'needs-refinement']);
    assert.equal(made?.title, 'Add the API');
    assert.equal(made?.author, login);
  });

  it('finds an issue it opened again by its marker, and none by another or by someone else', async () => {
    const planted: FakeApiIssue = {
      number: 9,
      labels: [],
      author: 'mallory',
      body: `Planted\n\n${marker}`,
      id: 555,
    };
    const { subIssues } = onFake([order(), planted]);
    assert.equal(await subIssues.findIssue(marker), undefined);
    const opened = await subIssues.openIssue('Add the API', `Body\n\n${marker}`, []);
    assert.deepStrictEqual(await subIssues.findIssue(marker), opened);
    assert.equal(await subIssues.findIssue('<!-- foedrum:["7-1","plan.web.issue"] -->'), undefined);
  });

  it('the search for an opened sub-issue lists only items updated since the batch was ordered', async () => {
    const orderedAt = '2026-12-22T09:00:00.000Z';
    const at = (number: number, created: string): FakeApiIssue => ({
      number,
      labels: [],
      author: login,
      body: marker,
      created,
    });
    const before = onFake([at(8, '2026-12-22T07:59:59Z')]);
    assert.equal(await before.subIssues.findIssue(marker, undefined, orderedAt), undefined);
    const after = onFake([at(8, '2026-12-22T07:59:59Z'), at(9, '2026-12-22T09:00:01Z')]);
    assert.deepStrictEqual(await after.subIssues.findIssue(marker, undefined, orderedAt), {
      number: 9,
      id: idOf(9),
    });
  });

  it("an issue opened a few minutes before the recorded order time by GitHub's clock is still found", async () => {
    const early = { labels: [], author: login, body: marker, created: '2026-12-22T08:55:00Z' };
    const { subIssues } = onFake([{ number: 8, ...early }]);
    assert.deepStrictEqual(
      await subIssues.findIssue(marker, undefined, '2026-12-22T09:00:00.000Z'),
      { number: 8, id: idOf(8) },
    );
  });

  it('adds a sub-issue by its id and reads the list back in order', async () => {
    const { api, subIssues } = onFake([order()]);
    const first = await subIssues.openIssue('First', 'one', []);
    const second = await subIssues.openIssue('Second', 'two', []);
    await subIssues.addSubIssue(7, second.id);
    await subIssues.addSubIssue(7, first.id);
    assert.deepStrictEqual(await subIssues.subIssues(7), [second, first]);
    assert.deepStrictEqual(api.issue(brewery, 7)?.subIssues, [second.number, first.number]);
  });

  it('a repeated add answers 422, and a list read shows the sub-issue is there', async () => {
    const { subIssues } = onFake([order()]);
    const child = await subIssues.openIssue('Child', 'one', []);
    await subIssues.addSubIssue(7, child.id);
    await assert.rejects(subIssues.addSubIssue(7, child.id), /GitHub answered 422 .*duplicate/);
    assert.deepStrictEqual(await subIssues.subIssues(7), [child]);
  });

  it('adds and reads "blocked by"', async () => {
    const { subIssues } = onFake([order()]);
    const blocker = await subIssues.openIssue('Blocker', 'one', []);
    const blocked = await subIssues.openIssue('Blocked', 'two', []);
    assert.deepStrictEqual(await subIssues.blockedBy(blocked.number), []);
    await subIssues.addBlockedBy(blocked.number, blocker.id);
    assert.deepStrictEqual(await subIssues.blockedBy(blocked.number), [blocker]);
    assert.deepStrictEqual(await subIssues.blockedBy(blocker.number), []);
    await assert.rejects(
      subIssues.addBlockedBy(blocked.number, blocker.id),
      /GitHub answered 422 .*already been taken/,
    );
  });

  it('finds no pull request by its marker, and asks nothing for an issue number that is none', async () => {
    const { api, subIssues } = onFake([order()]);
    const fetched = api.requests.length;
    for (const issue of [0, -1, 1.5]) {
      await assert.rejects(subIssues.subIssues(issue), /positive integer/);
      await assert.rejects(subIssues.addBlockedBy(issue, idOf(7)), /positive integer/);
    }
    assert.equal(api.requests.length, fetched);
    const pull = { id: 777, number: 3, state: 'open', user: { login }, labels: [], body: marker };
    const fake = fakeFetch([{ status: 200, body: [{ ...pull, pull_request: {} }] }]);
    const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
    assert.equal(await githubSubIssues({ client, brewery, login }).findIssue(marker), undefined);
  });

  it('finds an issue by its own login in any case, never one by another login or by nobody, even when the listing holds it', async () => {
    const listed = (author: { login: string } | null, id: number) => ({
      id,
      number: id,
      state: 'open',
      user: author,
      labels: [],
      body: marker,
    });
    const found = async (answer: unknown[]) => {
      const fake = fakeFetch([{ status: 200, body: answer }]);
      const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
      return githubSubIssues({ client, brewery, login }).findIssue(marker);
    };
    assert.equal(await found([listed({ login: 'mallory' }, 4), listed(null, 5)]), undefined);
    assert.deepStrictEqual(await found([listed({ login: 'Foedrum-Bot' }, 6)]), {
      number: 6,
      id: 6,
    });
  });

  it('takes issue 1, the lowest number there is', async () => {
    const { subIssues } = onFake([{ number: 1, labels: [], author: 'alice' }]);
    assert.deepStrictEqual(await subIssues.subIssues(1), []);
    assert.deepStrictEqual(await subIssues.blockedBy(1), []);
  });

  it('names the status GitHub refused an issue with', async () => {
    const fake = fakeFetch([
      { status: 410, body: { message: 'Issues are disabled for this repo' } },
    ]);
    const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
    await assert.rejects(
      githubSubIssues({ client, brewery, login }).openIssue('Title', 'Body', []),
      /GitHub answered 410 to opening an issue in acme\/brewery: Issues are disabled/,
    );
  });

  it('asks nothing once its signal has aborted, for a read and for a write', async () => {
    const fake = fakeFetch([]);
    const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
    const subIssues = githubSubIssues({ client, brewery, login });
    const signal = AbortSignal.abort(new Error('stopped'));
    await assert.rejects(subIssues.subIssues(7, signal));
    await assert.rejects(subIssues.addBlockedBy(9, idOf(8), signal));
    await assert.rejects(subIssues.openIssue('Title', 'Body', [], signal));
    assert.deepStrictEqual(fake.requests, []);
  });

  it('sends the numeric id and the API version 2026-03-10 on every call', async () => {
    const issue = (number: number) => ({
      id: idOf(number),
      number,
      state: 'open',
      user: { login },
      labels: [],
      body: marker,
    });
    const fake = fakeFetch([
      { status: 200, body: [issue(8)] },
      { status: 201, body: issue(9) },
      { status: 200, body: [] },
      { status: 201, body: issue(7) },
      { status: 200, body: [] },
      { status: 201, body: issue(9) },
    ]);
    const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
    const subIssues = githubSubIssues({ client, brewery, login });
    await subIssues.findIssue(marker);
    await subIssues.openIssue('Title', 'Body', ['recipe:nip']);
    await subIssues.subIssues(7);
    await subIssues.addSubIssue(7, idOf(9));
    await subIssues.blockedBy(9);
    await subIssues.addBlockedBy(9, idOf(8));
    const root = 'https://api.github.com/repos/acme/brewery';
    assert.deepStrictEqual(
      fake.requests.map(({ method, url, body }) => ({ method, url, body })),
      [
        {
          method: 'GET',
          url: `${root}/issues?state=all&creator=foedrum-bot&per_page=10`,
          body: undefined,
        },
        {
          method: 'POST',
          url: `${root}/issues`,
          body: { title: 'Title', body: 'Body', labels: ['recipe:nip'] },
        },
        { method: 'GET', url: `${root}/issues/7/sub_issues?per_page=10`, body: undefined },
        { method: 'POST', url: `${root}/issues/7/sub_issues`, body: { sub_issue_id: idOf(9) } },
        {
          method: 'GET',
          url: `${root}/issues/9/dependencies/blocked_by?per_page=10`,
          body: undefined,
        },
        {
          method: 'POST',
          url: `${root}/issues/9/dependencies/blocked_by`,
          body: { issue_id: idOf(8) },
        },
      ],
    );
    for (const { headers } of fake.requests) {
      assert.equal(headers['x-github-api-version'], '2026-03-10');
    }
  });
});
