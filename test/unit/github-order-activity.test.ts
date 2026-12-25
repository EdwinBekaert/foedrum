// What a claimed issue's history says of it: its events through the conditional reads, the edits
// of its body through GraphQL, and its comments, from synthetic answers through a fake `fetch`; no
// network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubOrderActivity, githubOrderApproval } from '../../src/github/order-activity.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { eventBuilders } from '../helpers/events.ts';
import { type Answer, fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';

const activityWith = (answers: Answer[]) => {
  const fake = fakeFetch(answers);
  const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
  return { activity: githubOrderActivity(createGitHubReads(client), client), ...fake };
};

const event = (id: number, more: object) => ({
  id,
  actor: { login: 'ada' },
  created_at: `2026-11-10T10:0${id}:00Z`,
  ...more,
});
const edits = (nodes: object[], hasNextPage = false, lastEditedAt: string | null = null) => ({
  status: 200,
  body: {
    data: {
      repository: {
        issueOrPullRequest: {
          lastEditedAt,
          userContentEdits: { pageInfo: { hasNextPage }, nodes },
        },
      },
    },
  },
});
const comment = {
  id: 501,
  user: { login: 'mallory' },
  author_association: 'NONE',
  created_at: '2026-11-10T11:00:00Z',
  updated_at: '2026-11-10T11:30:00Z',
  body: 'And dark mode.',
};

describe('githubOrderActivity', () => {
  it('reads who added each label and when, each change of the title, the edits of the body and every comment', async () => {
    const { activity, requests } = activityWith([
      {
        status: 200,
        body: [
          // Out of order: the events count in the order of their ids.
          event(3, { event: 'renamed', actor: null, rename: { from: 'a', to: 'b' } }),
          event(1, { event: 'labeled', label: { name: 'foedrum:brew' } }),
          event(2, { event: 'assigned' }),
        ],
      },
      edits([
        { editedAt: '2026-11-10T12:00:00Z', editor: { login: 'mallory' } },
        { editedAt: '2026-11-10T09:00:00Z', editor: null },
      ]),
      { status: 200, body: [comment] },
    ]);
    assert.deepStrictEqual(await activity('acme/web', 7), {
      labelled: [{ label: 'foedrum:brew', by: 'ada', at: '2026-11-10T10:01:00Z' }],
      renamed: [{ by: undefined, at: '2026-11-10T10:03:00Z' }],
      edited: [
        { by: 'mallory', at: '2026-11-10T12:00:00Z' },
        { by: undefined, at: '2026-11-10T09:00:00Z' },
      ],
      comments: [
        {
          id: 501,
          by: 'mallory',
          association: 'NONE',
          created: '2026-11-10T11:00:00Z',
          updated: '2026-11-10T11:30:00Z',
          body: 'And dark mode.',
        },
      ],
    });
    assert.deepStrictEqual(
      requests.map(({ method, url }) => `${method} ${url}`),
      [
        'GET https://api.github.com/repos/acme/web/issues/7/events?per_page=100',
        'POST https://api.github.com/graphql',
        'GET https://api.github.com/repos/acme/web/issues/7/comments?per_page=10',
      ],
    );
    assert.deepStrictEqual((requests[1]?.body as { variables?: unknown } | undefined)?.variables, {
      owner: 'acme',
      name: 'web',
      number: 7,
    });
  });

  it("the order activity of a claimed pull request reads its body's edits", async () => {
    const github = fakeGitHubApi({
      login: 'ada',
      issues: {
        'acme/web': [
          {
            number: 7,
            labels: [],
            author: 'mallory',
            pullRequest: true,
            edited: [{ by: 'mallory', at: '2026-11-10T12:00:00Z' }],
          },
        ],
      },
    });
    const client = createGitHubClient({ exec: ghOver(github.fetch).exec });
    const { edited } = await githubOrderActivity(createGitHubReads(client), client)('acme/web', 7);
    assert.deepStrictEqual(edited, [{ by: 'mallory', at: '2026-11-10T12:00:00Z' }]);
  });

  it('keeps the labels added in the order of their events, whatever order the page gives', async () => {
    const { activity } = activityWith([
      {
        status: 200,
        body: [
          event(2, { event: 'labeled', actor: { login: 'bea' }, label: { name: 'ready' } }),
          event(1, { event: 'labeled', label: { name: 'foedrum:brew' } }),
        ],
      },
      edits([]),
      { status: 200, body: [] },
    ]);
    assert.deepStrictEqual((await activity('acme/web', 7)).labelled, [
      { label: 'foedrum:brew', by: 'ada', at: '2026-11-10T10:01:00Z' },
      { label: 'ready', by: 'bea', at: '2026-11-10T10:02:00Z' },
    ]);
  });

  it('counts the time of the latest edit as an edit by nobody known when no edit of the history has it', async () => {
    const { activity } = activityWith([
      { status: 200, body: [] },
      edits(
        [{ editedAt: '2026-11-10T09:00:00Z', editor: { login: 'ada' } }],
        false,
        '2026-11-10T14:00:00Z',
      ),
      { status: 200, body: [] },
    ]);
    assert.deepStrictEqual((await activity('acme/web', 7)).edited, [
      { by: 'ada', at: '2026-11-10T09:00:00Z' },
      { by: undefined, at: '2026-11-10T14:00:00Z' },
    ]);
  });

  it('counts the latest edit once when the history lists it, though the issue has more edits than one page', async () => {
    const { activity } = activityWith([
      { status: 200, body: [] },
      edits(
        [
          { editedAt: '2026-11-10T14:00:00Z', editor: { login: 'bea' } },
          { editedAt: '2026-11-10T09:00:00Z', editor: { login: 'ada' } },
        ],
        true,
        '2026-11-10T14:00:00.000Z',
      ),
      { status: 200, body: [] },
    ]);
    const { edited } = await activity('acme/web', 7);
    assert.deepStrictEqual(edited, [
      { by: 'bea', at: '2026-11-10T14:00:00Z' },
      { by: 'ada', at: '2026-11-10T09:00:00Z' },
    ]);
  });

  it('fails on a labeled or renamed event without its time, and on GraphQL errors', async () => {
    for (const kind of ['labeled', 'renamed']) {
      const { created_at: _, ...untimed } = event(1, { event: kind, label: { name: 'x' } });
      const { activity } = activityWith([{ status: 200, body: [untimed] }]);
      await assert.rejects(activity('acme/web', 7), /the events of acme\/web#7/);
    }
    const { activity } = activityWith([
      { status: 200, body: [] },
      { status: 200, body: { data: null, errors: [{ message: 'Could not resolve' }] } },
    ]);
    await assert.rejects(activity('acme/web', 7), {
      message: 'GitHub refused the edits of acme/web#7: Could not resolve',
    });
  });

  it('fails on a labeled event without its label', async () => {
    const { activity } = activityWith([{ status: 200, body: [event(1, { event: 'labeled' })] }]);
    await assert.rejects(activity('acme/web', 7), {
      message: 'the events of acme/web#7 has a labeled event without its label',
    });
  });

  it('fails on a comment without the time it last changed', async () => {
    const { updated_at: _, ...untimed } = comment;
    const { activity } = activityWith([
      { status: 200, body: [] },
      edits([]),
      { status: 200, body: [untimed] },
    ]);
    await assert.rejects(activity('acme/web', 7), /the comments of acme\/web#7/);
  });
});

describe('githubOrderApproval reads the approval as the order check does (ADR 0373)', () => {
  const routeBy = '2026-11-11T00:00:00.000Z';
  const batchOf = (order: { issue: number; repo?: string }) => {
    const batchId = order.repo === undefined ? `${order.issue}-1` : 'web-7';
    const events = [
      eventBuilders['batch.ordered']({ batchId, order, routeBy, at: '2026-11-10T12:00:00.000Z' }),
    ];
    const batch = fold(events).batches.get(batchId);
    assert.ok(batch !== undefined);
    return batch;
  };
  const approvalWith = (answers: Answer[]) => {
    const fake = fakeFetch(answers);
    const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
    const approval = githubOrderApproval(createGitHubReads(client), {
      users: ['Ada'],
      filterOf: (repo) => (repo === 'acme/web' ? { labels: ['foedrum'] } : undefined),
    });
    return { approval, ...fake };
  };
  const labelled = (id: number, by: string, label: string, at: string) => ({
    id,
    event: 'labeled',
    actor: { login: by },
    label: { name: label },
    created_at: at,
  });

  it("the label of someone in users approves, at its time, and a stranger's or another label's does not", async () => {
    const { approval } = approvalWith([
      {
        status: 200,
        body: [
          labelled(1, 'mallory', 'foedrum', '2026-11-10T11:00:00Z'),
          labelled(2, 'ada', 'foedrum', '2026-11-10T10:00:00Z'),
          labelled(3, 'ada', 'other', '2026-11-10T11:30:00Z'),
        ],
      },
    ]);
    assert.deepEqual(await approval(batchOf({ issue: 7, repo: 'acme/web' })), {
      at: '2026-11-10T10:00:00Z',
      continued: false,
    });
  });

  it('a label outside the filter approves nothing', async () => {
    const { approval } = approvalWith([
      { status: 200, body: [labelled(1, 'ada', 'other', '2026-11-10T10:00:00Z')] },
    ]);
    assert.equal(await approval(batchOf({ issue: 7, repo: 'acme/web' })), undefined);
  });

  it('a Brewery order has no approval, and reads no events', async () => {
    const { approval, requests } = approvalWith([]);
    assert.equal(await approval(batchOf({ issue: 12 })), undefined);
    assert.deepEqual(requests, []);
  });
});
