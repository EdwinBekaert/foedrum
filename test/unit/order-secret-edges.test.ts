// The edges of the secret scan of a claimed issue that the batch's other tests leave: a Brewery order,
// which has no target issue to scan or to record for, an issue whose opener, title or body is gone, and
// the stop's lines for a batch that names no repository. Plain data and a fake `fetch`; no network.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { formatStuck } from '../../src/cli/stuck.ts';
import { fold } from '../../src/engine/fold.ts';
import { checkedPartsOf, createOrderSecretGate } from '../../src/engine/order-secrets.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubOrderParts } from '../../src/github/order-parts.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import type { StuckReason } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import {
  checkedAt,
  checkedEvent,
  commentPart,
  finding,
  issuePart,
  issueText,
  minute,
  noEdit,
  unchangedSanitizer,
} from '../helpers/order-secrets.ts';
import { stateOf, stuckBatch } from '../helpers/stuck-reasons.ts';

const breweryOrder = eventBuilders['batch.ordered']({ batchId: '12-1', order: { issue: 12 } });

describe('createOrderSecretGate: a Brewery order', () => {
  it('is refused, since no clone of a target repository holds the commits its text names', async () => {
    const brewery = fold([breweryOrder]).batches.get('12-1');
    assert.ok(brewery !== undefined);
    let read = 0;
    const gate = createOrderSecretGate({
      parts: async () => {
        read++;
        return [issueText('Title\nBody.')];
      },
      commits: async () => new Set(),
      sanitize: unchangedSanitizer,
      edit: noEdit,
    });
    await assert.rejects(gate(brewery, []), /batch 12-1 has no target repository/);
    assert.equal(read, 0);
  });
});

describe('checkedPartsOf: which batches are of the same target issue', () => {
  const state = fold([
    eventBuilders['batch.ordered']({ batchId: 'app-7', order: { issue: 7, repo: 'acme/app' } }),
    checkedEvent('app-7', [checkedAt(issuePart, minute(1))]),
    // A Brewery issue of the same number is another issue.
    eventBuilders['batch.ordered']({ batchId: '7-1', order: { issue: 7 } }),
    checkedEvent('7-1', [checkedAt(commentPart(9), minute(2))]),
  ]);
  const keys = (parts: readonly { part: { what: string }; at: string }[]) =>
    parts.map(({ part, at }) => `${part.what}@${at}`);

  it('holds nothing of a Brewery issue that has the number of the target issue', () => {
    assert.deepStrictEqual(keys(checkedPartsOf(state, 'acme/app', 7)), [`issue@${minute(1)}`]);
  });

  it('names the repository as GitHub does, whatever its case', () => {
    assert.deepStrictEqual(keys(checkedPartsOf(state, 'ACME/App', 7)), [`issue@${minute(1)}`]);
  });
});

describe('githubOrderParts: what an issue may lack', () => {
  const issue = JSON.parse(
    readFileSync(new URL('../fixtures/github/issue.json', import.meta.url), 'utf8'),
  ) as object;
  const options = { users: ['maintainer'], login: 'brewery-bot', filterOf: () => undefined };
  const readerOver = (answers: Parameters<typeof fakeFetch>[0]) => {
    const fake = fakeFetch(answers);
    const client = createGitHubClient({ exec: ghOver(fake.fetch).exec });
    return { read: githubOrderParts(createGitHubReads(client), client, options), ...fake };
  };
  const ordered = (order: { issue: number; repo?: string }) => {
    const batch = fold([
      eventBuilders['batch.ordered']({
        batchId: 'b-1',
        order,
        by: 'maintainer',
        via: 'terminal',
        at: '2026-11-10T10:00:00.000Z',
      }),
    ]).batches.get('b-1');
    assert.ok(batch !== undefined);
    return batch;
  };

  it('reads nothing of a Brewery order: it has no claimed issue', async () => {
    const { read, requests } = readerOver([]);
    assert.deepStrictEqual(await read(ordered({ issue: 12 })), []);
    assert.deepStrictEqual(requests, []);
  });

  it('makes an empty title and body of an issue that has neither, and names nobody for a deleted opener', async () => {
    // The activity is read first, the issue last.
    const { read } = readerOver([
      { status: 200, body: [] },
      {
        status: 200,
        body: {
          data: {
            repository: {
              issueOrPullRequest: {
                lastEditedAt: null,
                userContentEdits: { pageInfo: { hasNextPage: false }, nodes: [] },
              },
            },
          },
        },
      },
      { status: 200, body: [] },
      {
        status: 200,
        body: {
          ...issue,
          number: 7,
          title: undefined,
          body: null,
          user: null,
          created_at: '2026-11-10T09:00:00Z',
        },
      },
    ]);
    assert.deepStrictEqual(await read(ordered({ issue: 7, repo: 'acme/web' })), [
      { part: issuePart, at: '2026-11-10T09:00:00Z', text: '\n' },
    ]);
  });
});

describe('the stop on a secret of a batch that names no repository', () => {
  const reason: StuckReason = {
    kind: 'sanitize',
    stepId: 'plan',
    found: [finding(issuePart, 2, 'GitHub token')],
    more: 0,
  };
  const held = stuckBatch(reason, ['answer', 'cancel']);

  it('shows no link to the issue in foedrum stuck, and still what was found', () => {
    const text = formatStuck(stateOf(held));
    assert.ok(text.includes('GitHub token on line 2 of the issue by alice'), text);
    assert.ok(!text.includes('  issue: '), text);
  });

  it('names the issue by its number in the status comment', () => {
    assert.ok(renderStatus(held).includes('#41'));
  });
});
