// What Foedrum's edit of a part of a claimed issue (ADR 1729) makes of each answer of GitHub: a status
// that says the login may not make the edit, or does not take its text, is a refusal for the
// engineer; any other status fails the check, for the issue's part as for a comment's. A fake `gh`
// over a fake `fetch`, with synthetic answers; no network.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fold } from '../../src/engine/fold.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubOrderEdit } from '../../src/github/order-edit.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { commentPart, issuePart } from '../helpers/order-secrets.ts';

const batch = fold([
  eventBuilders['batch.ordered']({ batchId: 'web-21', order: { issue: 21, repo: 'acme/web' } }),
]).batches.get('web-21');
assert.ok(batch !== undefined);

const editAnswering = (status: number) => {
  const fake = fakeFetch([{ status, body: { message: `Answer ${status}` } }]);
  return githubOrderEdit(createGitHubClient({ exec: ghOver(fake.fetch).exec }));
};

describe('githubOrderEdit: which answers are a refusal', () => {
  for (const status of [403, 404, 410, 422]) {
    it(`answers a ${status} for a comment as a refusal that says it`, async () => {
      const result = await editAnswering(status)(batch, commentPart(501), 'Cleaned.');
      assert.ok(result.kind === 'refused', result.kind);
      assert.match(result.refusal, new RegExp(`${status}.*Answer ${status}`));
    });

    it(`answers a ${status} for the issue as a refusal that says it`, async () => {
      const result = await editAnswering(status)(batch, issuePart, 'Title\nBody.');
      assert.ok(result.kind === 'refused', result.kind);
      assert.match(result.refusal, new RegExp(`${status}.*acme/web#21.*Answer ${status}`));
    });
  }

  for (const status of [401, 500, 502]) {
    it(`fails on a ${status}, for a comment and for the issue, with no refusal to show`, async () => {
      await assert.rejects(
        editAnswering(status)(batch, commentPart(501), 'Cleaned.'),
        new RegExp(`${status}.*acme/web`),
      );
      await assert.rejects(
        editAnswering(status)(batch, issuePart, 'Title\nBody.'),
        new RegExp(`${status}.*acme/web#21`),
      );
    });
  }
});
