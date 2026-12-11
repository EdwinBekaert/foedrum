// The intake's reads of GitHub: the open issues of a target repository and
// how a pull request stands, from synthetic answers in the shape GitHub's REST API gives
// (test/fixtures/github/), through a fake `fetch`; no network.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createGitHubClient } from '../../src/github/client.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { githubTargetTracker } from '../../src/github/tracker.ts';
import { type Answer, fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/github/${name}.json`, import.meta.url), 'utf8'));

const api = 'https://api.github.com';
const listing = `${api}/repos/acme/web/issues?state=open&sort=created&direction=asc&per_page=10`;

/**
 * How many of the longest bodies GitHub keeps (65,536 characters, 6 bytes each as `\u` escapes)
 * fit in the client's 4 MiB answer limit.
 */
const longestFit = Math.floor((4 * 1024 * 1024) / (65_536 * 6 + 4096));
const perPage = (url: string | undefined): number =>
  Number(new URL(url ?? 'https://x').searchParams.get('per_page'));

const pullRequest = 'https://github.com/acme/web/pull/12';
const noDependencies = { blocked_by: 0, total_blocked_by: 0, blocking: 0, total_blocking: 0 };

const trackerWith = (answers: Answer[]) => {
  const fake = fakeFetch(answers);
  const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
  return { tracker: githubTargetTracker(createGitHubReads(client)), requests: fake.requests };
};

const pull = (fields: Record<string, unknown>): Answer => ({
  status: 200,
  body: { ...(fixture('pull-merged') as object), ...fields },
});

describe('githubTargetTracker', () => {
  describe('issues', () => {
    it('lists the open issues oldest first, as the intake reads them', async () => {
      // Issue 7's body stands for hostile input: what the intake reads of an issue has no body.
      const { tracker, requests } = trackerWith([{ status: 200, body: fixture('issues') }]);
      assert.deepStrictEqual(await tracker.issues('acme/web'), [
        {
          number: 7,
          title: 'Add a dark theme',
          state: 'open',
          pullRequest: false,
          labels: ['foedrum', 'ui'],
          milestone: 'M1',
          assignees: ['alice'],
          author: 'alice',
          created: '2026-10-14T08:00:00.000Z',
          // Two of its three blockers are open: `blocked_by` counts only those.
          blockedBy: 2,
        },
        {
          number: 8,
          title: 'A pull request, listed among the issues',
          state: 'open',
          pullRequest: true,
          labels: ['foedrum'],
          milestone: undefined,
          assignees: [],
          author: 'bob',
          created: '2026-10-15T08:00:00.000Z',
          blockedBy: 0,
        },
        // A deleted account is nobody, so never an allow-listed author.
        {
          number: 9,
          title: 'Opened by an account that was deleted since',
          state: 'open',
          pullRequest: false,
          labels: [],
          milestone: undefined,
          assignees: [],
          author: '',
          created: '2026-10-15T09:00:00.000Z',
          // Its one blocker is closed, whether completed or not planned: none blocks it.
          blockedBy: 0,
        },
      ]);
      assert.deepStrictEqual(
        requests.map(({ method, url }) => [method, url]),
        [['GET', listing]],
      );
    });

    it('reads labels given as plain names, and assignees given as null', async () => {
      const item = {
        number: 10,
        state: 'open',
        user: { login: 'alice' },
        labels: ['foedrum'],
        created_at: '2026-10-14T08:00:00Z',
        issue_dependencies_summary: noDependencies,
      };
      const { tracker } = trackerWith([
        { status: 200, body: [{ ...item, assignees: null, milestone: null }] },
      ]);
      const [issue] = await tracker.issues('acme/web');
      assert.deepStrictEqual(issue?.labels, ['foedrum']);
      assert.deepStrictEqual(issue?.assignees, []);
    });

    it('reads how many open blockers the listing counts, not how many it ever had', async () => {
      const [item] = fixture('issues') as Record<string, unknown>[];
      const summary = { ...noDependencies, blocked_by: 1, total_blocked_by: 4 };
      const { tracker } = trackerWith([
        { status: 200, body: [{ ...item, issue_dependencies_summary: summary }] },
      ]);
      const [issue] = await tracker.issues('acme/web');
      assert.equal(issue?.blockedBy, 1);
    });

    it('fails on a listed issue with no dependencies summary, naming the repository', async () => {
      const [item] = fixture('issues') as Record<string, unknown>[];
      const { issue_dependencies_summary: _, ...unsummarised } = item ?? {};
      const { tracker } = trackerWith([{ status: 200, body: [unsummarised] }]);
      await assert.rejects(tracker.issues('acme/web'), /the open issues of acme\/web/);
    });

    it('lists a pull request, which GitHub gives no dependencies summary, beside the issues', async () => {
      const items = fixture('issues') as Record<string, unknown>[];
      // GitHub's issue listing holds pull requests too, and a pull request item carries no summary.
      const listed = items.map((item) => {
        if (item.pull_request === undefined) return item;
        const { issue_dependencies_summary: _, ...pull } = item;
        return pull;
      });
      const { tracker } = trackerWith([{ status: 200, body: listed }]);
      const issues = await tracker.issues('acme/web');
      // A pull request is never claimed, so it counts no blockers.
      assert.deepStrictEqual(
        issues.map(({ number, pullRequest, blockedBy }) => ({ number, pullRequest, blockedBy })),
        [
          { number: 7, pullRequest: false, blockedBy: 2 },
          { number: 8, pullRequest: true, blockedBy: 0 },
          { number: 9, pullRequest: false, blockedBy: 0 },
        ],
      );
    });

    it('asks again with the ETag, and an unchanged listing answers the same issues', async () => {
      const { tracker, requests } = trackerWith([
        { status: 200, body: fixture('issues'), headers: { etag: 'W/"issues"' } },
        { status: 304 },
      ]);
      const first = await tracker.issues('acme/web');
      assert.deepStrictEqual(await tracker.issues('acme/web'), first);
      assert.equal(requests[1]?.headers['if-none-match'], 'W/"issues"');
    });

    it('asks for pages small enough that a page of the longest issues stays under the answer limit', async () => {
      const { tracker, requests } = trackerWith([{ status: 200, body: [] }]);
      await tracker.issues('acme/web');
      // Anyone may open issues on a public repository: a page of long ones must not stop the
      // listing.
      assert.ok(perPage(requests[0]?.url) >= 1);
      assert.ok(perPage(requests[0]?.url) <= longestFit, `per_page ${perPage(requests[0]?.url)}`);
    });

    it('reads every page of the listing', async () => {
      const [first, ...rest] = fixture('issues') as unknown[];
      const { tracker } = trackerWith([
        {
          status: 200,
          body: [first],
          headers: { link: `<${api}/repositories/42/issues?page=2>; rel="next"` },
        },
        { status: 200, body: rest },
      ]);
      assert.deepStrictEqual(
        (await tracker.issues('acme/web')).map(({ number }) => number),
        [7, 8, 9],
      );
    });

    it("asks GitHub for the filter's labels, never its milestone (ADR 0068)", async () => {
      const { tracker, requests } = trackerWith([{ status: 200, body: [] }]);
      await tracker.issues('acme/web', { labels: ['foedrum', 'good first issue', 'a&b'] });
      const url = new URL(requests[0]?.url ?? '');
      assert.equal(url.searchParams.get('labels'), 'foedrum,good first issue,a&b');
      assert.equal(url.searchParams.get('state'), 'open');
      assert.equal(url.searchParams.get('milestone'), null);
      const withMilestone = trackerWith([{ status: 200, body: [] }]);
      await withMilestone.tracker.issues('acme/web', { labels: ['foedrum'], milestone: 'M1' });
      const asked = new URL(withMilestone.requests[0]?.url ?? '');
      assert.deepStrictEqual(
        [asked.searchParams.get('labels'), asked.searchParams.get('milestone')],
        ['foedrum', null],
      );
    });

    it('lists every open issue for a filter with a label GitHub cannot be asked for: one with a comma', async () => {
      const { tracker, requests } = trackerWith([{ status: 200, body: [] }]);
      await tracker.issues('acme/web', { labels: ['foedrum', 'size: s, m'] });
      assert.equal(requests[0]?.url, listing);
    });

    it('reads a repository with 6,000 open issues and 3 candidates in one page', async () => {
      const [issue] = fixture('issues') as Record<string, unknown>[];
      const candidates = [1, 2, 3].map((number) => ({ ...issue, number, labels: ['foedrum'] }));
      const requests: string[] = [];
      // GitHub as it filters: only the candidates carry the label; without it, 600 pages.
      const fetch = (async (input: string | URL | Request) => {
        const url = new URL(String(input));
        requests.push(url.href);
        const filtered = url.searchParams.get('labels') === 'foedrum';
        const page = Number(url.searchParams.get('page') ?? '1');
        const body = filtered
          ? candidates
          : Array.from({ length: 10 }, (_, index) => ({ ...issue, number: page * 10 + index }));
        const link =
          !filtered && page < 600
            ? `<${api}/repositories/42/issues?page=${page + 1}>; rel="next"`
            : '';
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json', ...(link === '' ? {} : { link }) },
        });
      }) as typeof globalThis.fetch;
      const client = createGitHubClient({ exec: ghOver(fetch).exec });
      const tracker = githubTargetTracker(createGitHubReads(client));
      const issues = await tracker.issues('acme/web', { labels: ['foedrum'] });
      assert.deepStrictEqual(
        issues.map(({ number }) => number),
        [1, 2, 3],
      );
      assert.equal(requests.length, 1);
    });

    it('fails on an answer it cannot read, naming the repository', async () => {
      const broken = [{ number: 'seven', state: 'open', labels: [], assignees: [] }];
      const { tracker } = trackerWith([{ status: 200, body: broken }]);
      await assert.rejects(tracker.issues('acme/web'), /the open issues of acme\/web/);
      const missing = trackerWith([{ status: 404, body: { message: 'Not Found' } }]);
      await assert.rejects(missing.tracker.issues('acme/web'), /404 .*acme\/web: Not Found/);
    });

    it('refuses a repository that is no owner/name before asking GitHub', async () => {
      const { tracker, requests } = trackerWith([]);
      await assert.rejects(tracker.issues('acme/../x'), /owner\/name/);
      assert.equal(requests.length, 0);
    });

    it('stops when its signal aborts', async () => {
      const { tracker, requests } = trackerWith(['hang']);
      const controller = new AbortController();
      const reading = tracker.issues('acme/web', undefined, controller.signal);
      controller.abort(new Error('the pass is past its deadline'));
      await assert.rejects(reading, /past its deadline/);
      assert.equal(requests[0]?.signal?.aborted, true);
    });
  });

  describe('labelsAdded (ADR 0359)', () => {
    const events = `${api}/repos/acme/web/issues/7/events?per_page=100`;

    it('reads who added each label, oldest first, from the issue events: a deleted account as nobody', async () => {
      const { tracker, requests } = trackerWith([{ status: 200, body: fixture('issue-events') }]);
      assert.deepStrictEqual(await tracker.labelsAdded('acme/web', 7), [
        { label: 'foedrum', by: 'alice' },
        { label: 'ui', by: undefined },
        { label: 'foedrum', by: 'mallory' },
      ]);
      assert.deepStrictEqual(
        requests.map(({ method, url }) => [method, url]),
        [['GET', events]],
      );
    });

    it('reads every page of the events, and keeps them in the order they happened', async () => {
      const [first, ...rest] = fixture('issue-events') as unknown[];
      const { tracker } = trackerWith([
        {
          status: 200,
          // A page that lists a later event first: the order is the events' own.
          body: [...rest.slice(2), first],
          headers: { link: `<${api}/repositories/42/issues/7/events?page=2>; rel="next"` },
        },
        { status: 200, body: rest.slice(0, 2) },
      ]);
      assert.deepStrictEqual(
        (await tracker.labelsAdded('acme/web', 7)).map(({ by }) => by),
        ['alice', undefined, 'mallory'],
      );
    });

    it('asks again with the ETag, and unchanged events answer the same addings', async () => {
      const { tracker, requests } = trackerWith([
        { status: 200, body: fixture('issue-events'), headers: { etag: 'W/"events"' } },
        { status: 304 },
      ]);
      const first = await tracker.labelsAdded('acme/web', 7);
      assert.deepStrictEqual(await tracker.labelsAdded('acme/web', 7), first);
      assert.equal(requests[1]?.headers['if-none-match'], 'W/"events"');
    });

    it('fails on an event it cannot read, or a refusal, naming the issue', async () => {
      const broken = [{ id: 1, event: 'labeled', actor: { login: 'alice' }, label: {} }];
      const { tracker } = trackerWith([{ status: 200, body: broken }]);
      await assert.rejects(tracker.labelsAdded('acme/web', 7), /the events of acme\/web#7/);
      const missing = trackerWith([{ status: 404, body: { message: 'Not Found' } }]);
      await assert.rejects(
        missing.tracker.labelsAdded('acme/web', 7),
        /404 .*acme\/web#7: Not Found/,
      );
    });

    it('fails on a labeled event without its label, rather than leave out an adding', async () => {
      const { tracker } = trackerWith([
        { status: 200, body: [{ id: 1, event: 'labeled', actor: { login: 'alice' } }] },
      ]);
      await assert.rejects(
        tracker.labelsAdded('acme/web', 7),
        /the events of acme\/web#7 has a labeled event without its label/,
      );
    });
  });

  describe('blockers', () => {
    const links = `${api}/repos/acme/web/issues/7/dependencies/blocked_by`;

    it('reads each issue it is blocked by with its repository and state: one in another repository, and one closed as not planned as closed', async () => {
      const { tracker, requests } = trackerWith([
        { status: 200, body: fixture('issue-blocked-by') },
      ]);
      assert.deepStrictEqual(await tracker.blockers('acme/web', 7), [
        { repo: 'acme/web', number: 3, state: 'open' },
        { repo: 'acme/api', number: 12, state: 'open' },
        { repo: 'acme/web', number: 5, state: 'closed' },
      ]);
      assert.deepStrictEqual(
        requests.map(({ method, url }) => [method, url.split('?')[0]]),
        [['GET', links]],
      );
    });

    it('reads no blockers of an issue with none', async () => {
      const { tracker } = trackerWith([{ status: 200, body: [] }]);
      assert.deepStrictEqual(await tracker.blockers('acme/web', 7), []);
    });

    it('asks for the links in pages small enough that a page of the longest issues stays under the answer limit', async () => {
      const { tracker, requests } = trackerWith([{ status: 200, body: [] }]);
      await tracker.blockers('acme/web', 7);
      assert.ok(perPage(requests[0]?.url) >= 1);
      assert.ok(perPage(requests[0]?.url) <= longestFit, `per_page ${perPage(requests[0]?.url)}`);
    });

    it('reads every page of the links', async () => {
      const [first, ...rest] = fixture('issue-blocked-by') as unknown[];
      const { tracker } = trackerWith([
        {
          status: 200,
          body: [first],
          headers: {
            link: `<${api}/repositories/42/issues/7/dependencies/blocked_by?page=2>; rel="next"`,
          },
        },
        { status: 200, body: rest },
      ]);
      assert.deepStrictEqual(
        (await tracker.blockers('acme/web', 7)).map(({ number }) => number),
        [3, 12, 5],
      );
    });

    it('asks again with the ETag, and unchanged links answer the same blockers', async () => {
      const { tracker, requests } = trackerWith([
        { status: 200, body: fixture('issue-blocked-by'), headers: { etag: 'W/"links"' } },
        { status: 304 },
      ]);
      const first = await tracker.blockers('acme/web', 7);
      assert.deepStrictEqual(await tracker.blockers('acme/web', 7), first);
      assert.equal(first.length, 3);
      assert.equal(requests[1]?.headers['if-none-match'], 'W/"links"');
    });

    it('fails on a blocker it cannot read, or a refusal, naming the issue', async () => {
      const [item] = fixture('issue-blocked-by') as Record<string, unknown>[];
      const { repository_url: _, ...homeless } = item ?? {};
      const broken = trackerWith([{ status: 200, body: [homeless] }]);
      await assert.rejects(broken.tracker.blockers('acme/web', 7), /acme\/web#7/);
      const missing = trackerWith([{ status: 404, body: { message: 'Not Found' } }]);
      await assert.rejects(missing.tracker.blockers('acme/web', 7), /404 .*acme\/web#7: Not Found/);
    });

    it('refuses to read the blockers in a repository that is no owner/name before asking GitHub', async () => {
      const { tracker, requests } = trackerWith([]);
      await assert.rejects(tracker.blockers('acme/../x', 7), /owner\/name/);
      assert.equal(requests.length, 0);
    });

    it('stops reading the blockers when its signal aborts', async () => {
      const { tracker, requests } = trackerWith(['hang']);
      const controller = new AbortController();
      const reading = tracker.blockers('acme/web', 7, controller.signal);
      controller.abort(new Error('the pass is past its deadline'));
      await assert.rejects(reading, /past its deadline/);
      assert.equal(requests[0]?.signal?.aborted, true);
    });
  });

  describe('pullRequest', () => {
    it('reads a merged pull request as merged', async () => {
      const { tracker, requests } = trackerWith([{ status: 200, body: fixture('pull-merged') }]);
      assert.equal(await tracker.pullRequest(pullRequest), 'merged');
      assert.equal(requests[0]?.url, `${api}/repos/acme/web/pulls/12`);
    });

    it('reads a pull request as merged from either merged or merged_at alone', async () => {
      const byTime = trackerWith([pull({ merged: undefined, merged_at: '2026-10-16T09:00:00Z' })]);
      assert.equal(await byTime.tracker.pullRequest(pullRequest), 'merged');
      const byFlag = trackerWith([pull({ merged: true, merged_at: null })]);
      assert.equal(await byFlag.tracker.pullRequest(pullRequest), 'merged');
    });

    it('reads a closed pull request that was not merged as closed, and an open one as open', async () => {
      const closed = trackerWith([pull({ merged: false, merged_at: null })]);
      assert.equal(await closed.tracker.pullRequest(pullRequest), 'closed');
      const open = trackerWith([
        pull({ state: 'open', merged: false, merged_at: null, closed_at: null }),
      ]);
      assert.equal(await open.tracker.pullRequest(pullRequest), 'open');
    });

    it('asks again with the ETag', async () => {
      const { tracker, requests } = trackerWith([
        { status: 200, body: fixture('pull-merged'), headers: { etag: '"pr"' } },
        { status: 304 },
      ]);
      await tracker.pullRequest(pullRequest);
      assert.equal(await tracker.pullRequest(pullRequest), 'merged');
      assert.equal(requests[1]?.headers['if-none-match'], '"pr"');
    });

    it('refuses a URL that names no pull request before asking GitHub', async () => {
      const { tracker, requests } = trackerWith([]);
      for (const url of [
        'https://github.com/acme/web/issues/12',
        'https://github.com/acme/web/pull/0',
        'https://github.com/acme/web/pull/12/files',
        'https://github.com/acme/../pull/12',
        'not a url',
      ]) {
        await assert.rejects(tracker.pullRequest(url), /not a pull request/, url);
      }
      assert.equal(requests.length, 0);
    });

    it('fails on an answer it cannot read, naming the pull request', async () => {
      const { tracker } = trackerWith([pull({ state: 'merged' })]);
      await assert.rejects(tracker.pullRequest(pullRequest), /acme\/web#12/);
      const missing = trackerWith([{ status: 404, body: { message: 'Not Found' } }]);
      await assert.rejects(missing.tracker.pullRequest(pullRequest), /404 .*acme\/web#12/);
    });

    it('stops when its signal aborts', async () => {
      const { tracker, requests } = trackerWith(['hang']);
      const controller = new AbortController();
      const reading = tracker.pullRequest(pullRequest, controller.signal);
      controller.abort(new Error('the pass is past its deadline'));
      await assert.rejects(reading, /past its deadline/);
      assert.equal(requests[0]?.signal?.aborted, true);
    });
  });
});
