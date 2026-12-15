// Foedrum's edit of a part of a claimed issue the sanitizer changed (ADR 1729): the comment's body, or
// the issue's title and body from the part's first line and the rest, through a fake `gh` over a fake
// `fetch` with synthetic answers in the shape GitHub's REST API gives; no network.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubOrderEdit } from '../../src/github/order-edit.ts';
import { eventBuilders } from '../helpers/events.ts';
import { type Answer, fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { commentPart, issuePart } from '../helpers/order-secrets.ts';

const issue = JSON.parse(
  readFileSync(new URL('../fixtures/github/issue.json', import.meta.url), 'utf8'),
) as object;

const api = 'https://api.github.com';
const batch = fold([
  eventBuilders['batch.ordered']({ batchId: 'web-21', order: { issue: 21, repo: 'acme/web' } }),
]).batches.get('web-21');
assert.ok(batch !== undefined);

const editWith = (answers: Answer[]) => {
  const fake = fakeFetch(answers);
  const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
  return { edit: githubOrderEdit(client), requests: fake.requests };
};
const asked = (requests: { method: string; url: string; body: unknown }[]) =>
  requests.map(({ method, url, body }) => ({ method, url, body }));

const editedAt = '2026-11-10T11:00:00Z';
const comment = { id: 501, user: { login: 'mallory' }, body: 'Cleaned.', updated_at: editedAt };

describe('githubOrderEdit', () => {
  it("edits a comment's body by its id in the batch's repository, and answers the time GitHub gives it", async () => {
    const { edit, requests } = editWith([{ status: 200, body: comment }]);
    assert.deepStrictEqual(await edit(batch, commentPart(501), 'Cleaned.'), {
      kind: 'edited',
      at: editedAt,
    });
    assert.deepStrictEqual(asked(requests), [
      {
        method: 'PATCH',
        url: `${api}/repos/acme/web/issues/comments/501`,
        body: { body: 'Cleaned.' },
      },
    ]);
  });

  it("edits the issue's title from the first line of its part and its body from the rest, and answers the time GitHub gives it", async () => {
    const { edit, requests } = editWith([
      { status: 200, body: { ...issue, number: 21, updated_at: editedAt } },
    ]);
    assert.deepStrictEqual(await edit(batch, issuePart, 'Dark theme\nPlease add one.\n\nMore.'), {
      kind: 'edited',
      at: editedAt,
    });
    assert.deepStrictEqual(asked(requests), [
      {
        method: 'PATCH',
        url: `${api}/repos/acme/web/issues/21`,
        body: { title: 'Dark theme', body: 'Please add one.\n\nMore.' },
      },
    ]);
  });

  it("splits the issue's part at its first line break only, so a body that starts with a blank line keeps it", async () => {
    const { edit, requests } = editWith([
      { status: 200, body: { ...issue, number: 21, updated_at: editedAt } },
    ]);
    await edit(batch, issuePart, 'Title\n\nBody.');
    assert.deepStrictEqual(requests[0]?.body, { title: 'Title', body: '\nBody.' });
  });

  it('splits a part that starts with a line break into an empty title and the rest as the body', async () => {
    const { edit, requests } = editWith([
      { status: 200, body: { ...issue, number: 21, updated_at: editedAt } },
    ]);
    await edit(batch, issuePart, '\nBody only.');
    assert.deepStrictEqual(requests[0]?.body, { title: '', body: 'Body only.' });
  });

  it('edits a part that is only a title with an empty body', async () => {
    const { edit, requests } = editWith([
      { status: 200, body: { ...issue, number: 21, updated_at: editedAt } },
    ]);
    await edit(batch, issuePart, 'Only a title');
    assert.deepStrictEqual(requests[0]?.body, { title: 'Only a title', body: '' });
  });

  it("answers GitHub's refusal when the login may not edit the comment, naming the repository and what GitHub said", async () => {
    const { edit } = editWith([
      { status: 403, body: { message: 'Resource not accessible by integration' } },
    ]);
    const result = await edit(batch, commentPart(501), 'Cleaned.');
    assert.ok(result.kind === 'refused', result.kind);
    assert.match(result.refusal, /403/);
    assert.match(result.refusal, /acme\/web/);
    assert.match(result.refusal, /Resource not accessible by integration/);
  });

  it('answers a refusal for text GitHub does not accept, as the engineer can change it by hand', async () => {
    const { edit } = editWith([{ status: 422, body: { message: 'Validation Failed' } }]);
    const result = await edit(batch, issuePart, 'Title\nBody.');
    assert.ok(result.kind === 'refused', result.kind);
    assert.match(result.refusal, /422.*Validation Failed/);
  });

  it('fails, with no refusal to show, when GitHub answers a server error, so the check runs again at the next tick', async () => {
    const { edit } = editWith([{ status: 500, body: { message: 'Server Error' } }]);
    await assert.rejects(edit(batch, commentPart(501), 'Cleaned.'), /500.*acme\/web/);
  });

  it('refuses a Brewery order, whose batch names no target repository, before it asks GitHub', async () => {
    const brewery = fold([
      eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } }),
    ]).batches.get('12-1');
    assert.ok(brewery !== undefined);
    const { edit, requests } = editWith([]);
    await assert.rejects(
      edit(brewery, commentPart(501), 'Cleaned.'),
      /batch 12-1 has no target repository/,
    );
    assert.deepStrictEqual(requests, []);
  });
});
