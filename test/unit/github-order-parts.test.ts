// The parts of a claimed issue the secret scan reads, through the conditional GitHub reads, from
// synthetic answers through a fake `fetch`; no network.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubOrderParts } from '../../src/github/order-parts.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { eventBuilders } from '../helpers/events.ts';
import { type Answer, fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';

const issue = JSON.parse(
  readFileSync(new URL('../fixtures/github/issue.json', import.meta.url), 'utf8'),
) as object;

// A person ordered it at 10:00, so what changed up to that second is approved as it was.
const batch = fold([
  eventBuilders['batch.ordered']({
    batchId: 'web-7',
    order: { issue: 7, repo: 'acme/web' },
    by: 'maintainer',
    via: 'terminal',
    at: '2026-11-10T10:00:00.000Z',
  }),
]).batches.get('web-7');
assert.ok(batch !== undefined);

const options = { users: ['maintainer'], login: 'brewery-bot', filterOf: () => undefined };

const partsWith = (answers: Answer[]) => {
  const fake = fakeFetch(answers);
  const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
  return { read: githubOrderParts(createGitHubReads(client), client, options), ...fake };
};

const events = { status: 200, body: [] };
const edits = (nodes: object[] = []) => ({
  status: 200,
  body: {
    data: {
      repository: {
        issueOrPullRequest: {
          lastEditedAt: null,
          userContentEdits: { pageInfo: { hasNextPage: false }, nodes },
        },
      },
    },
  },
});
const comment = (id: number, updated: string, body: string, login = 'mallory') => ({
  id,
  user: { login },
  author_association: 'NONE',
  created_at: updated,
  updated_at: updated,
  body,
});
const opened = {
  status: 200,
  body: { ...issue, number: 7, body: 'Dark theme, please.', created_at: '2026-11-10T09:00:00Z' },
};

describe('githubOrderParts', () => {
  it("reads the issue's title and body by its opener, and the comments its approval approved, by their authors", async () => {
    const { read, requests } = partsWith([
      events,
      edits([{ editedAt: '2026-11-10T09:45:00Z', editor: { login: 'alice' } }]),
      {
        status: 200,
        body: [
          comment(501, '2026-11-10T09:30:00Z', 'Me too.'),
          // Changed after the order: no brewer reads it before the engineer's continue.
          comment(502, '2026-11-10T11:00:00Z', 'And dark mode.'),
        ],
      },
      opened,
    ]);
    assert.deepStrictEqual(await read(batch), [
      {
        part: { what: 'issue' },
        by: 'alice',
        at: '2026-11-10T09:45:00Z',
        text: 'Add a dark theme\nDark theme, please.',
      },
      {
        part: { what: 'comment', comment: 501 },
        by: 'mallory',
        at: '2026-11-10T09:30:00Z',
        text: 'Me too.',
      },
    ]);
    assert.equal(requests.at(-1)?.url, 'https://api.github.com/repos/acme/web/issues/7');
  });

  it('reads the issue after its activity, so its text is never older than the time it is dated by', async () => {
    const { read, requests } = partsWith([events, edits(), { status: 200, body: [] }, opened]);
    await read(batch);
    const paths = requests.map(({ url }) => new URL(url).pathname);
    assert.deepStrictEqual(paths, [
      '/repos/acme/web/issues/7/events',
      '/graphql',
      '/repos/acme/web/issues/7/comments',
      '/repos/acme/web/issues/7',
    ]);
  });

  it('dates the issue by its activity when an edit lands between the two reads, so the edit is scanned at the next attempt', async () => {
    const { read } = partsWith([
      // The activity lists no edit: the issue was never edited when it was read.
      events,
      edits(),
      { status: 200, body: [] },
      // Edited at 09:50 after that, so its body is newer than the activity.
      {
        status: 200,
        body: { ...opened.body, body: 'Dark theme, with a new body.' },
      },
    ]);
    assert.deepStrictEqual(await read(batch), [
      {
        part: { what: 'issue' },
        by: 'alice',
        at: '2026-11-10T09:00:00Z',
        text: 'Add a dark theme\nDark theme, with a new body.',
      },
    ]);
  });

  it('dates an issue never edited at its creation', async () => {
    const { read } = partsWith([events, edits(), { status: 200, body: [] }, opened]);
    assert.equal((await read(batch))[0]?.at, '2026-11-10T09:00:00Z');
  });

  it('holds no part for an issue a person deleted, and stops no batch (ADR 0144)', async () => {
    const { read } = partsWith([{ status: 410, body: { message: 'This issue was deleted' } }]);
    assert.deepStrictEqual(await read(batch), []);
  });

  it('holds no part for an issue a person deleted between the reads of its activity and of itself', async () => {
    const { read } = partsWith([
      events,
      edits(),
      { status: 200, body: [] },
      { status: 410, body: { message: 'This issue was deleted' } },
    ]);
    assert.deepStrictEqual(await read(batch), []);
  });

  it('fails when the issue cannot be read after its activity was', async () => {
    for (const [failure, said] of [
      [{ status: 500, body: { message: 'Server Error' } }, /GitHub answered 500 to .*acme\/web#7/],
      [
        { status: 410, body: { message: 'Issues are disabled for this repo' } },
        /GitHub answered 410 to .*acme\/web#7: Issues are disabled/,
      ],
    ] as const) {
      const { read } = partsWith([events, edits(), { status: 200, body: [] }, failure]);
      await assert.rejects(read(batch), said);
    }
  });

  it('fails when the issue cannot be read, so that no attempt starts unchecked', async () => {
    for (const failure of [
      { status: 404, body: { message: 'Not Found' } },
      { status: 500, body: { message: 'Server Error' } },
      // Every issue of a repository that turned issues off: the issue may come back.
      { status: 410, body: { message: 'Issues are disabled for this repo' } },
    ]) {
      const { read } = partsWith([failure]);
      await assert.rejects(read(batch), /acme\/web#7/);
    }
  });

  it('fails when its comments cannot be read', async () => {
    const { read } = partsWith([events, edits(), { status: 502, body: { message: 'Bad' } }]);
    await assert.rejects(read(batch), /the comments of acme\/web#7/);
  });
});
