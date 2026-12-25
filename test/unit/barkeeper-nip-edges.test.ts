// The limits of the Barkeeper's `recipe <issue> nip` and `concurrency` that need no GitHub API:
// a Brewery that cannot say who may write, a right taken back meanwhile, and what rack left of a
// batch. Through runCli on an in-memory event store; no process starts and no file is written.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { recordedChange } from '../../src/cli/concurrency-config.ts';
import type { CliContext, CliResult } from '../../src/cli/run.ts';
import { effectMarker } from '../../src/engine/claim-effects.ts';
import { decide } from '../../src/engine/decide.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { emptyState, fold } from '../../src/engine/fold.ts';
import { type ClaimHost, orderEffects } from '../../src/engine/issue-claims.ts';
import type { NipIssue } from '../../src/engine/nipper.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { githubNipIssue } from '../../src/github/order-activity.ts';
import { githubOrderLabels } from '../../src/github/order-text.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import { BreweryConfig } from '../../src/schemas/brewery-config.ts';
import { append, BARKEEPER, eventsOf, grantsOf, REASON } from '../helpers/barkeeper.ts';
import { fromBarkeeper, stopRecipes, storeAt } from '../helpers/barkeeper-stops.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeFetch } from '../helpers/fake-fetch.ts';
import { ghOver } from '../helpers/fake-gh.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { config } from '../helpers/serve-brewery.ts';

const brewery = (fields: Record<string, unknown> = {}): BreweryConfig =>
  BreweryConfig.parse(
    JSON.parse(config(fields, { alias: 'web', intake: { labels: ['foedrum'] } })),
  );

const written = (fields: Partial<NipIssue> = {}): NipIssue => ({
  author: 'ann',
  pullRequest: false,
  labels: [],
  labelled: [],
  renamed: [],
  edited: [],
  comments: [],
  body: 'The notice names last year.',
  login: 'brew-bot',
  ...fields,
});

const granted = (): EventStore => storeAt([], grantsOf(['nipper']));

const nip = (
  store: EventStore,
  target: string,
  overrides: Partial<CliContext> = {},
): Promise<CliResult> =>
  fromBarkeeper(store, ['recipe', target, 'nip', 'a small fix'], {
    config: () => brewery(),
    nipIssue: async () => written(),
    ...overrides,
  });

const ordered = (store: EventStore): string[] =>
  eventsOf(store).flatMap((event) => (event.type === 'batch.ordered' ? [event.batchId] : []));

const refused = (store: EventStore, result: CliResult, why: RegExp): void => {
  assert.equal(result.exitCode, 1, result.stdout);
  assert.match(result.stderr, why);
  assert.deepEqual(ordered(store), []);
};

describe('recipe nip from the Barkeeper, where GitHub alone cannot say', () => {
  it('orders nothing in a Brewery whose foedrum.jsonc names no brewery', async () => {
    const store = granted();
    const { brewery: _, ...unnamed } = brewery();
    refused(store, await nip(store, '#7', { config: () => unnamed }), /"brewery"/);
  });

  it('orders nothing in a Brewery that names no users, since nobody may have written the issue', async () => {
    const store = granted();
    const { users: _, ...nobody } = brewery();
    refused(store, await nip(store, '#7', { config: () => nobody }), /opened by ann/);
  });

  it('orders nothing where nothing reads GitHub', async () => {
    const store = granted();
    const result = await fromBarkeeper(store, ['recipe', '#7', 'nip', 'a small fix'], {
      config: () => brewery(),
    });
    refused(store, result, /nothing here reads GitHub/);
  });

  it('orders nothing when the right is taken back while the issue is claimed', async () => {
    const store = granted();
    const host: ClaimHost = {
      create: async () => 'created',
      read: async () => undefined,
      delete: async () => false,
      isPullRequest: async () => {
        append(store, [eventBuilders['right.revoked']({ kind: 'nipper' })]);
        return false;
      },
    };
    refused(store, await nip(store, 'web#7', { claims: () => host }), /no right nipper/);
  });

  it('orders nothing of the Brewery issue of a claimed batch that rack archived', async () => {
    const store = granted();
    const result = await nip(store, '#12', {
      archived: () => new Set(['web-7']),
      nipIssue: async () =>
        written({
          author: 'ann',
          body: 'The order of acme/web#7.\n\n<!-- foedrum:["web-7","order.issue"] -->',
        }),
    });
    refused(store, result, /archived/);
  });

  it('orders nothing of such an issue when line breaks follow the marker in its body', async () => {
    const store = granted();
    const marker = effectMarker(effectKey.encode({ batchId: 'web-7', effect: orderEffects.open }));
    const result = await nip(store, '#12', {
      archived: () => new Set(['web-7']),
      nipIssue: async () => written({ body: `The order of acme/web#7.\r\n\r\n${marker}\r\n` }),
    });
    refused(store, result, /archived/);
  });

  it('orders an issue whose body carries the order marker of a batch that was not archived', async () => {
    const store = granted();
    const result = await nip(store, '#12', {
      archived: () => new Set(['web-8']),
      nipIssue: async () => written({ body: '<!-- foedrum:["web-7","order.issue"] -->' }),
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(ordered(store), ['12-1']);
  });

  it('accepts no command that carries why its reader refused it, right or no right', () => {
    const state = fold(grantsOf(['nipper']), emptyState);
    const decision = decide(
      state,
      {
        kind: 'recipe',
        batchId: '7-1',
        recipe: 'nip',
        reason: 'a small fix',
        orders: { issue: 7 },
        refusedText: 'the right was not there yet',
        barkeeperReason: REASON,
        by: 'ada',
        via: BARKEEPER,
      },
      {
        now: new Date('2026-10-15T12:00:00.000Z'),
        recipes: stopRecipes,
        reminderMs: 1,
        routingMs: 1,
      },
    );
    assert.deepEqual(decision, { kind: 'refused', reason: 'the right was not there yet' });
  });
});

describe('what nip reads of an issue on GitHub', () => {
  it('reads an issue that has no body as one with an empty body', async () => {
    const github = fakeGitHubApi({
      login: 'brew-bot',
      issues: { 'acme/brewery': [{ number: 7, labels: [], author: 'ann' }] },
    });
    const client = createGitHubClient({ exec: ghOver(github.fetch).exec });
    const read = githubNipIssue(createGitHubReads(client), client, 'acme/brewery');
    const { body, author, login } = await read({ issue: 7 });
    assert.deepEqual([body, author, login], ['', 'ann', 'brew-bot']);
  });
});

describe('the labels of an issue', () => {
  it('are read by name, whether GitHub lists each as a string or as an object', async () => {
    const issue = {
      number: 7,
      state: 'open',
      user: null,
      labels: ['recipe:cellarman', { name: 'foedrum' }],
    };
    const { fetch } = fakeFetch([{ status: 200, body: issue }]);
    const client = createGitHubClient({ exec: ghOver(fetch).exec });
    const labels = githubOrderLabels(createGitHubReads(client), 'acme/brewery');
    assert.deepEqual(await labels({ issue: 7 }), ['recipe:cellarman', 'foedrum']);
  });
});

describe('the date of an order the Barkeeper gives', () => {
  it('is the time from before the issue is read, so the order check asks about a change made meanwhile', async () => {
    const store = granted();
    let now = new Date('2026-10-15T12:00:00.000Z');
    const host: ClaimHost = {
      create: async () => 'created',
      read: async () => undefined,
      delete: async () => false,
      isPullRequest: async () => false,
    };
    const result = await nip(store, 'web#7', {
      claims: () => host,
      now: () => now,
      nipIssue: async () => {
        now = new Date('2026-10-15T12:05:00.000Z');
        return written();
      },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(
      eventsOf(store).flatMap((event) => (event.type === 'batch.ordered' ? [event.at] : [])),
      ['2026-10-15T12:00:00.000Z'],
    );
  });
});

describe('a comment that was edited, on an issue nip reads', () => {
  const made = '2026-10-02T00:00:00Z';
  const changed = '2026-10-03T00:00:00Z';
  const comment = (fields: Record<string, unknown> = {}) => ({
    id: 1,
    node_id: 'IC_1',
    user: { login: 'ann' },
    body: 'Please also change the footer.',
    author_association: 'MEMBER',
    created_at: made,
    updated_at: changed,
    ...fields,
  });
  /** What GitHub's history of the comment holds, its latest edit at `changed` unless said. */
  const history = (
    editors: (string | null)[],
    { lastEditedAt = changed as string | null, hasNextPage = false } = {},
  ) => ({
    lastEditedAt,
    userContentEdits: {
      pageInfo: { hasNextPage },
      nodes: editors.map((login) => ({
        editedAt: changed,
        editor: login === null ? null : { login },
      })),
    },
  });

  /** `recipe #7 nip` on a Brewery issue with `listed` as its one comment, edited as `node` says. */
  const nipCommented = async (node: unknown, listed: unknown = comment()) => {
    const github = fakeGitHubApi({
      login: 'brew-bot',
      issues: { 'acme/brewery': [{ number: 7, labels: [], author: 'ann' }] },
      instead: (method, url) => {
        if (url.pathname.endsWith('/comments')) return { status: 200, body: [listed] };
        // The body's edits are asked by number, a comment's by its node id.
        return url.pathname === '/graphql' && asked.at(-1)?.includes('node(id:')
          ? { status: 200, body: { data: { node } } }
          : undefined;
      },
    });
    const asked: string[] = [];
    const fetch: typeof globalThis.fetch = (input, init) => {
      asked.push(String(init?.body ?? ''));
      return github.fetch(input, init);
    };
    const client = createGitHubClient({ exec: ghOver(fetch).exec });
    const read = githubNipIssue(createGitHubReads(client), client, 'acme/brewery');
    const store = granted();
    const result = await nip(store, '#7', { nipIssue: (_, order) => read(order) });
    return { store, result };
  };

  const ordersIt = async (node: unknown, listed?: unknown): Promise<void> => {
    const { store, result } = await nipCommented(node, listed);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(ordered(store), ['7-1']);
  };

  const refusesIt = async (why: RegExp, node: unknown, listed?: unknown): Promise<void> => {
    const { store, result } = await nipCommented(node, listed);
    refused(store, result, why);
  };

  it('is refused when a login outside users edited the comment of a user', () =>
    refusesIt(/changed in a comment by mallory/, history(['mallory', 'ann'])));

  it('is ordered when users alone edited it', () => ordersIt(history(['ann'])));

  it('is refused when the editor’s account was deleted', () =>
    refusesIt(/changed in a comment by a deleted account/, history([null])));

  it('is refused when the history lists no edit at the time of the latest', () =>
    refusesIt(/changed in a comment by a deleted account/, history([])));

  it('is refused when it has more edits than one read lists', () =>
    refusesIt(/changed in a comment by/, history(['ann'], { hasNextPage: true })));

  it('is ordered when GitHub says no edit was made, though the comment changed', () =>
    ordersIt(history([], { lastEditedAt: null })));

  it('is ordered when its brewers do not read it', () =>
    ordersIt(history(['mallory']), comment({ author_association: 'NONE' })));

  it('is refused when GitHub names no id to read its edits by', () =>
    refusesIt(/no node id/, history(['ann']), comment({ node_id: undefined })));

  it('is refused when its edits cannot be read', () => refusesIt(/not what it should be/, null));
});

describe('a recorded change of the counts', () => {
  it('says why where foedrum.jsonc would no longer pass its schema, and gives no text', () => {
    const result = recordedChange(config(), { concurrency: 21 });
    assert.equal(result.kind, 'refused');
    assert.match(result.kind === 'refused' ? result.reason : '', /concurrency/);
    assert.equal('text' in result, false);
  });
});

describe('concurrency from the Barkeeper', () => {
  it('writes nothing over a foedrum.jsonc whose counts cannot be read, since it records the old ones', async () => {
    const store = storeAt([], grantsOf(['settings']));
    const writes: string[] = [];
    const configFile = {
      read: () => config({ concurrency: 99 }),
      write: (text: string) => void writes.push(text),
    };
    const result = await fromBarkeeper(store, ['concurrency', '9'], { configFile });
    assert.equal(result.exitCode, 1, result.stdout);
    assert.match(result.stderr, /foedrum\.jsonc .*concurrency/);
    assert.deepEqual(writes, []);
  });
});
