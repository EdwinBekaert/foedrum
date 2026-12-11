// The review threads of a pull request on GitHub (#1794): a thread found by the id of its first
// comment, a reply made in it and the thread resolved, as the Brewery's own login, from synthetic
// answers in the shape GitHub's GraphQL and REST APIs give, through a fake `gh` over a fake `fetch`;
// no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MarkedComment } from '../../src/engine/claim-effects.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubReviewThreads } from '../../src/github/review-threads.ts';
import { type Answer, fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';

const api = 'https://api.github.com';
const repo = 'acme/web';
const marker = '<!-- foedrum:["b1","plan",2,"reply.501"] -->';
const graphql = `${api}/graphql`;

// Only what a poster builds is postable; these tests read the GitHub layer alone.
const marked = (text: string) => text as MarkedComment;

const threadsWith = (answers: Answer[], login = 'alice') => {
  const fake = fakeFetch(answers);
  const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
  return { threads: githubReviewThreads({ client, login }), requests: fake.requests };
};

const commentIn = (databaseId: number, body: string, login: string | null) => ({
  databaseId,
  body,
  author: login === null ? null : { login },
});

/** A thread of a review as GraphQL gives it: its node id, whether it is resolved, and its comments. */
const thread = (id: string, isResolved: boolean, ...comments: ReturnType<typeof commentIn>[]) => ({
  id,
  isResolved,
  comments: { nodes: comments },
});

/** One page of the review threads of a pull request, with the cursor of the next page when it has one. */
const page = (nodes: unknown[], next?: string): Answer => ({
  status: 200,
  body: {
    data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            pageInfo: { hasNextPage: next !== undefined, endCursor: next ?? null },
            nodes,
          },
        },
      },
    },
  },
});

const asked = (request: { body: unknown } | undefined) =>
  request?.body as { query: string; variables: Record<string, unknown> };

describe('githubReviewThreads: finding the thread a comment starts', () => {
  it("finds the thread by the id of its first comment, with the Brewery's own reply that ends with the marker", async () => {
    const { threads, requests } = threadsWith([
      page([
        thread('PRT_other', false, commentIn(400, 'Another remark.', 'ada')),
        thread(
          'PRT_a',
          false,
          commentIn(501, 'Call it --json.', 'ada'),
          commentIn(900, `Fixed in abc1234.\n\n${marker}`, 'Alice'),
        ),
      ]),
    ]);
    assert.deepStrictEqual(await threads.find(repo, 12, 501, marker), {
      id: 'PRT_a',
      resolved: false,
      reply: 900,
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.method, 'POST');
    assert.equal(requests[0]?.url, graphql);
    const values = Object.values(asked(requests[0]).variables);
    assert.ok(
      values.includes('acme') && values.includes('web') && values.includes(12),
      `${values}`,
    );
  });

  it('says whether the thread is resolved, and has no reply when the Brewery made none', async () => {
    const { threads } = threadsWith([
      page([thread('PRT_a', true, commentIn(501, 'Call it --json.', 'ada'))]),
    ]);
    assert.deepStrictEqual(await threads.find(repo, 12, 501, marker), {
      id: 'PRT_a',
      resolved: true,
    });
  });

  it('counts no reply that someone else made or that has no author, whatever it ends with', async () => {
    const { threads } = threadsWith([
      page([
        thread(
          'PRT_a',
          false,
          commentIn(501, 'Call it --json.', 'ada'),
          commentIn(901, `Planted\n\n${marker}`, 'mallory'),
          commentIn(902, `Ghost\n\n${marker}`, null),
        ),
      ]),
    ]);
    assert.deepStrictEqual(await threads.find(repo, 12, 501, marker), {
      id: 'PRT_a',
      resolved: false,
    });
  });

  it('counts no comment that only mentions the marker before the end of its body', async () => {
    const { threads } = threadsWith([
      page([
        thread(
          'PRT_a',
          false,
          commentIn(501, 'Call it --json.', 'ada'),
          commentIn(903, `${marker} and more`, 'alice'),
        ),
      ]),
    ]);
    assert.deepStrictEqual(await threads.find(repo, 12, 501, marker), {
      id: 'PRT_a',
      resolved: false,
    });
  });

  it('reads on to the next page for a thread that is not on the first', async () => {
    const { threads, requests } = threadsWith([
      page([thread('PRT_other', false, commentIn(400, 'Another remark.', 'ada'))], 'CURSOR_1'),
      page([thread('PRT_a', false, commentIn(501, 'Call it --json.', 'ada'))]),
    ]);
    assert.deepStrictEqual(await threads.find(repo, 12, 501, marker), {
      id: 'PRT_a',
      resolved: false,
    });
    assert.equal(requests.length, 2);
    assert.ok(Object.values(asked(requests[1]).variables).includes('CURSOR_1'));
  });

  it('says gone when no thread starts at the comment, as for a comment a person deleted', async () => {
    const { threads } = threadsWith([
      page([thread('PRT_other', false, commentIn(400, 'Another remark.', 'ada'))], 'CURSOR_1'),
      page([]),
    ]);
    assert.equal(await threads.find(repo, 12, 501, marker), 'gone');
  });

  it('says gone for a comment that is a reply in a thread, never the thread it is in', async () => {
    const { threads } = threadsWith([
      page([
        thread(
          'PRT_a',
          false,
          commentIn(501, 'Call it --json.', 'ada'),
          commentIn(900, 'Done, thanks.', 'ada'),
        ),
      ]),
    ]);
    assert.equal(await threads.find(repo, 12, 900, marker), 'gone');
  });

  it('fails on a GraphQL error or an answer it did not expect', async () => {
    const { threads } = threadsWith([
      { status: 200, body: { data: null, errors: [{ message: 'Resource not accessible' }] } },
      { status: 200, body: { data: { repository: { pullRequest: { reviewThreads: 7 } } } } },
    ]);
    await assert.rejects(threads.find(repo, 12, 501, marker), /Resource not accessible/);
    await assert.rejects(threads.find(repo, 12, 501, marker), /not what it should be/);
  });
});

describe('githubReviewThreads: replying in a thread', () => {
  const own = (id: number, body: string) => ({ id, user: { login: 'alice' }, body });

  it('replies to the first comment of the thread and answers the id of the new comment', async () => {
    const { threads, requests } = threadsWith([{ status: 201, body: own(900, 'Fixed') }]);
    assert.equal(await threads.reply(repo, 12, 501, marked('Fixed')), 900);
    assert.deepStrictEqual(
      requests.map(({ method, url, body }) => ({ method, url, body })),
      [
        {
          method: 'POST',
          url: `${api}/repos/acme/web/pulls/12/comments/501/replies`,
          body: { body: 'Fixed' },
        },
      ],
    );
  });

  it('says gone when the comment is not there any more', async () => {
    const { threads } = threadsWith([{ status: 404, body: { message: 'Not Found' } }]);
    assert.equal(await threads.reply(repo, 12, 501, marked('Fixed')), 'gone');
  });

  it('fails on an answer it did not expect, naming the repository and never the token', async () => {
    const { threads } = threadsWith([
      { status: 500, body: { message: 'Server Error' } },
      { status: 403, body: { message: 'Resource not accessible' } },
    ]);
    await assert.rejects(threads.reply(repo, 12, 501, marked('x')), /500.*acme\/web.*Server Error/);
    await assert.rejects(threads.reply(repo, 12, 501, marked('x')), (error: Error) => {
      assert.match(error.message, /403.*acme\/web/);
      assert.doesNotMatch(error.message, /ghp_test/);
      return true;
    });
  });

  it('refuses a comment id that is no positive integer before it asks GitHub', async () => {
    const { threads, requests } = threadsWith([]);
    await assert.rejects(threads.reply(repo, 12, 0, marked('x')), /comment id/);
    await assert.rejects(threads.reply(repo, 12, 1.5, marked('x')), /comment id/);
    assert.deepStrictEqual(requests, []);
  });
});

describe('githubReviewThreads: resolving a thread', () => {
  const resolved = {
    status: 200,
    body: { data: { resolveReviewThread: { thread: { id: 'PRT_a', isResolved: true } } } },
  };

  it('resolves the thread with resolveReviewThread, by its node id', async () => {
    const { threads, requests } = threadsWith([resolved]);
    assert.equal(await threads.resolve(repo, 'PRT_a'), 'resolved');
    assert.equal(requests[0]?.url, graphql);
    const { query, variables } = asked(requests[0]);
    assert.match(query, /resolveReviewThread/);
    assert.deepStrictEqual(variables, { input: { threadId: 'PRT_a' } });
  });

  it('says gone when GitHub finds no thread with that id', async () => {
    const { threads } = threadsWith([
      {
        status: 200,
        body: {
          data: null,
          errors: [{ message: "Could not resolve to a node with the global id of 'PRT_a'" }],
        },
      },
    ]);
    assert.equal(await threads.resolve(repo, 'PRT_a'), 'gone');
  });

  it('fails on any other GraphQL error, and on an answer it did not expect', async () => {
    const { threads } = threadsWith([
      { status: 200, body: { data: null, errors: [{ message: 'Resource not accessible' }] } },
      { status: 200, body: { data: { resolveReviewThread: null } } },
    ]);
    await assert.rejects(threads.resolve(repo, 'PRT_a'), /Resource not accessible/);
    await assert.rejects(threads.resolve(repo, 'PRT_a'), /not what it should be/);
  });
});
