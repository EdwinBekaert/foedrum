import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { codeHost, fileJournal, type Journal } from '../../scripts/demo/code-host.ts';
import { BREW_ORDER, BREWERY, LOGIN, ORDER, TARGET } from '../../scripts/demo/core.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import { effectKey } from '../../src/engine/effect-key.ts';
import { recordChecks } from '../../src/engine/pr-checks.ts';
import { pullRequestKey, pushKey } from '../../src/engine/pull-request.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { githubCheckReader } from '../../src/github/checks.ts';
import { createGitHubClient } from '../../src/github/client.ts';
import { createGitHubReads } from '../../src/github/reads.ts';
import type { PushResult } from '../../src/schemas/store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const api = 'https://api.github.com';

const memoryJournal = (): Journal & { kept: string[] } => {
  const kept: string[] = [];
  return { kept, lines: () => [...kept], append: (line) => kept.push(line) };
};

const send = (host: { fetch: typeof fetch }, method: string, path: string, body?: unknown) =>
  host.fetch(`${api}${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe('the demo code host', () => {
  it('lists the order on the Brewery repository, opened by the user, and answers the login', async () => {
    const host = await codeHost(memoryJournal());
    const listed = (await (
      await send(host, 'GET', `/repos/${BREWERY}/issues?labels=${ORDER.labels.join(',')}`)
    ).json()) as { number: number; title: string; user: { login: string } }[];
    assert.deepStrictEqual(
      listed.map(({ number, title, user }) => ({ number, title, author: user.login })),
      [{ number: ORDER.number, title: ORDER.title, author: ORDER.author }],
    );
    const user = (await (await send(host, 'GET', '/user')).json()) as { login: string };
    assert.equal(user.login, LOGIN);
  });

  it('answers gh as the tests fake gh does', async () => {
    const host = await codeHost(memoryJournal());
    const result = await host.exec('gh', ['api', '--include', '--hostname', 'github.com', 'user'], {
      cwd: '.',
    });
    assert.equal(result.exitCode, 0, result.output);
    assert.match(result.stdout, /^HTTP\/1\.1 200/);
    assert.match(result.stdout, new RegExp(`"login":"${LOGIN}"`));
  });

  it('lists the second order only once it is labelled, also for the next code host', async () => {
    const journal = memoryJournal();
    const first = await codeHost(journal);
    const labelled = `/repos/${BREWERY}/issues?labels=${ORDER.labels.join(',')}`;
    const numbers = async (host: { fetch: typeof fetch }) =>
      ((await (await send(host, 'GET', labelled)).json()) as { number: number }[]).map(
        ({ number }) => number,
      );
    assert.deepStrictEqual(await numbers(first), [ORDER.number]);
    const labels = `/repos/${BREWERY}/issues/${BREW_ORDER.number}/labels`;
    assert.equal((await send(first, 'POST', labels, { labels: ORDER.labels })).status, 200);
    assert.deepStrictEqual(await numbers(await codeHost(journal)), [
      ORDER.number,
      BREW_ORDER.number,
    ]);
  });

  it('keeps a pull request and a comment for the next code host opened on its journal', async () => {
    const journal = memoryJournal();
    const first = await codeHost(journal);
    const pull = { head: 'foedrum/demo.brewery/1-1/demo.web', base: 'main', title: 'T', body: 'B' };
    assert.equal((await send(first, 'POST', `/repos/${TARGET}/pulls`, pull)).status, 201);
    const comments = `/repos/${BREWERY}/issues/${ORDER.number}/comments`;
    assert.equal((await send(first, 'POST', comments, { body: 'Brewing' })).status, 201);

    const second = await codeHost(journal);
    assert.deepStrictEqual(
      second.pulls().map(({ head, title }) => ({ head, title })),
      [{ head: pull.head, title: 'T' }],
    );
    assert.deepStrictEqual(second.comments(BREWERY, ORDER.number), [
      { author: LOGIN, body: 'Brewing' },
    ]);
    // The same head is refused, as GitHub would refuse it.
    assert.equal((await send(second, 'POST', `/repos/${TARGET}/pulls`, pull)).status, 422);
    // An edit made after the restart lands on the comment made before it.
    const [made] = (await (await send(second, 'GET', comments)).json()) as { id: number }[];
    assert.equal(
      (
        await send(second, 'PATCH', `/repos/${BREWERY}/issues/comments/${made?.id}`, {
          body: 'On tap',
        })
      ).status,
      200,
    );
    const third = await codeHost(journal);
    assert.deepStrictEqual(third.comments(BREWERY, ORDER.number), [
      { author: LOGIN, body: 'On tap' },
    ]);
  });

  it('plays a merge and a release again for the next code host opened on its journal', async () => {
    const journal = memoryJournal();
    const first = await codeHost(journal);
    const pull = { head: 'foedrum/demo.brewery/1-1/demo.web', base: 'main', title: 'T', body: 'B' };
    const opened = await send(first, 'POST', `/repos/${TARGET}/pulls`, pull);
    const { number } = (await opened.json()) as { number: number };
    const at = '2026-11-02T10:00:00.000Z';
    first.merge(TARGET, number, { sha: 'a'.repeat(40), at });
    first.release(TARGET, { tag: 'v1.4.0', commit: 'b'.repeat(40), at, notes: 'French' });

    const second = await codeHost(journal);
    const read = (await (await send(second, 'GET', `/repos/${TARGET}/pulls/${number}`)).json()) as {
      merge_commit_sha: string;
    };
    assert.equal(read.merge_commit_sha, 'a'.repeat(40));
    assert.deepStrictEqual(second.pulls()[0]?.merged, { sha: 'a'.repeat(40), at });
    const latest = (await (
      await send(second, 'GET', `/repos/${TARGET}/releases/latest`)
    ).json()) as {
      tag_name: string;
      body: string;
    };
    assert.deepStrictEqual(
      { tag: latest.tag_name, notes: latest.body },
      { tag: 'v1.4.0', notes: 'French' },
    );
  });

  it('plays a release again holding the merge made before it (regression test)', async () => {
    const journal = memoryJournal();
    const first = await codeHost(journal);
    const pull = { head: 'foedrum/demo.brewery/1-1/demo.web', base: 'main', title: 'T', body: 'B' };
    const opened = await send(first, 'POST', `/repos/${TARGET}/pulls`, pull);
    const { number } = (await opened.json()) as { number: number };
    const at = '2026-11-02T10:00:00.000Z';
    first.merge(TARGET, number, { sha: 'a'.repeat(40), at });
    first.release(TARGET, { tag: 'v1.4.0', commit: 'b'.repeat(40), at });
    const second = await codeHost(journal);
    const compared = await send(
      second,
      'GET',
      `/repos/${TARGET}/compare/v1.4.0...${'a'.repeat(40)}`,
    );
    assert.equal(((await compared.json()) as { status: string }).status, 'behind');
  });

  it('keeps a merge it refuses out of its journal (regression test)', async () => {
    const journal = memoryJournal();
    const first = await codeHost(journal);
    assert.throws(() =>
      first.merge(TARGET, 99, { sha: 'a'.repeat(40), at: '2026-11-02T10:00:00.000Z' }),
    );
    assert.deepStrictEqual(journal.kept, []);
    // The next code host opens on that journal.
    assert.deepStrictEqual((await codeHost(journal)).pulls(), []);
  });

  it('starts with the issues and the visibilities it is set up with, instead of the orders', async () => {
    const order = { number: 5, labels: ['recipe:mash'], author: 'ann', title: 'Ladder' };
    const host = await codeHost(memoryJournal(), {
      issues: { [BREWERY]: [order] },
      visibilities: { 'demo/lib': 'public' },
    });
    const listed = (await (await send(host, 'GET', `/repos/${BREWERY}/issues`)).json()) as {
      number: number;
    }[];
    assert.deepStrictEqual(
      listed.map(({ number }) => number),
      [5],
    );
    const lib = (await (await send(host, 'GET', '/repos/demo/lib')).json()) as {
      visibility: string;
    };
    assert.equal(lib.visibility, 'public');
  });

  it('keeps no read', async () => {
    const journal = memoryJournal();
    const host = await codeHost(journal);
    await send(host, 'GET', `/repos/${TARGET}/pulls?head=demo:x`);
    await send(host, 'GET', `/repos/${BREWERY}/issues/${ORDER.number}`);
    assert.deepStrictEqual(journal.kept, []);
  });

  it("serve's checks watch reads an on-tap pull request on the demo's code host without a failure", async () => {
    const host = await codeHost(memoryJournal());
    const pull = { head: 'foedrum/demo.brewery/1-1/demo.web', base: 'main', title: 'T', body: 'B' };
    const opened = await send(host, 'POST', `/repos/${TARGET}/pulls`, pull);
    const { html_url: url } = (await opened.json()) as { html_url: string };
    // A batch on tap with that pull request, as the ledger of the demo's first order has it.
    const store = openSqliteEventStore(':memory:');
    const recipes = fakeRecipes({ half: fakeRecipe({ steps: ['plan'], pullRequests: [url] }) });
    const log = createCommandLog({ store, recipes });
    const now = new Date('2026-10-31T09:00:00.000Z');
    const accept = (command: Parameters<CommandLog['issue']>[0]): void =>
      assert.equal(log.issue(command, now).kind, 'accepted');
    const ref = { batchId: '1-1', stepId: 'plan', attempt: 1 };
    accept({ kind: 'order', batchId: '1-1', order: { issue: ORDER.number, repo: TARGET } });
    accept({ kind: 'route', batchId: '1-1', recipe: 'half', reason: 'label', source: 'label' });
    accept({
      kind: 'record',
      event: eventBuilders['step.started']({ at: '2026-10-15T12:00:00.000Z', ...ref }),
    });
    accept({
      kind: 'finish',
      ...ref,
      ending: { kind: 'succeeded', output: { status: 'done', summary: 'Done', assumptions: [] } },
    });
    const pushed: PushResult = { branch: pull.head, commit: 'c'.repeat(40), from: 'start' };
    for (const [key, result] of [
      [pushKey('1-1'), pushed],
      [pullRequestKey('1-1'), url],
    ] as const) {
      accept({
        kind: 'record',
        event: eventBuilders['effect.applied']({ key: effectKey.encode(key), result }),
      });
    }
    // One pass of the watch, run now rather than waited for between on tap and serve's stop.
    const client = createGitHubClient({ exec: host.exec });
    const failures: string[] = [];
    await recordChecks(
      {
        log,
        reader: githubCheckReader(createGitHubReads(client), client),
        clock: () => now,
        failed: (what, error) => failures.push(`${what}: ${error}`),
      },
      new AbortController().signal,
    );
    assert.deepStrictEqual(failures, []);
    assert.equal(log.state().batches.get('1-1')?.pullRequestChecks?.[url]?.kind, 'pending');
    store.close();
  });
});

describe('fileJournal', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('demo-journal');
  });
  afterEach(() => dir.remove());

  it('has no line until one is appended, then each one in order, also when opened again', () => {
    const path = join(dir.path, 'code-host.jsonl');
    const journal = fileJournal(path);
    assert.deepStrictEqual(journal.lines(), []);
    journal.append('{"a":1}');
    journal.append('{"b":2}');
    assert.deepStrictEqual(fileJournal(path).lines(), ['{"a":1}', '{"b":2}']);
  });
});
