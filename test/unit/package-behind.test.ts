// How far main is past the commit of an installed package: what serve asks GitHub's compare and
// records, and the line status says from that record. gh is a fake that answers as GitHub's compare
// does; no process starts and nothing reaches the network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fetchPackageBehind, readPackageBehind } from '../../src/cli/package-behind.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { ExecProcess } from '../../src/platform/processes.ts';
import { ghAnswering, ghOver } from '../helpers/fake-gh.ts';

const COMMIT = 'a1'.repeat(20);
const OTHER = 'b2'.repeat(20);
const INSTALL = /install the newest package and restart serve/;

/** A gh whose GitHub answers every request with `status` and `body`. */
const answering = (body: unknown, status = 200) =>
  ghOver(async () => new Response(JSON.stringify(body), { status }));

describe('fetchPackageBehind', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  const ask = (exec: ExecProcess, commit: string | undefined = COMMIT, signal?: AbortSignal) =>
    fetchPackageBehind({ exec, commit, store, signal });
  const earlier = { commit: COMMIT, behind: 5 };
  const recorded = () => store.withTransaction((tx) => tx.putPackageBehind(earlier));

  it('says one commit, not "1 commits", when main is one commit past the package', async () => {
    const line = await ask(answering({ status: 'ahead', ahead_by: 1 }).exec);
    assert.match(line ?? '', /\b1 commit behind\b/);
    assert.match(line ?? '', INSTALL);
    assert.deepEqual(store.packageBehind(), { commit: COMMIT, behind: 1 });
  });

  it('says nothing and records 0 over an earlier count when GitHub answers 0', async () => {
    recorded();
    const { exec, calls } = answering({ status: 'identical', ahead_by: 0 });
    assert.equal(await ask(exec), undefined);
    assert.equal(calls.length, 1);
    assert.deepEqual(store.packageBehind(), { commit: COMMIT, behind: 0 });
  });

  it('asks for the second page of one commit, so the answer stays small however far main is', async () => {
    // The first page of a compare lists every changed file, which can pass the client's limit.
    const asked: (string | null)[][] = [];
    const { exec } = ghOver(async (input) => {
      const query = new URL(String(input)).searchParams;
      asked.push([query.get('per_page'), query.get('page')]);
      return new Response(JSON.stringify({ status: 'ahead', ahead_by: 41 }));
    });
    await ask(exec);
    assert.deepEqual(asked, [['1', '2']]);
  });

  it('asks GitHub nothing and records nothing for a package with no commit', async () => {
    const { exec, calls } = answering({ status: 'ahead', ahead_by: 41 });
    assert.equal(await fetchPackageBehind({ exec, commit: undefined, store }), undefined);
    assert.deepEqual(calls, []);
    assert.equal(store.packageBehind(), undefined);
  });

  /** What `ask` gives where GitHub cannot be asked: one line that says so. */
  const assertSaidInOneLine = (line: string | undefined, why: RegExp) => {
    assert.match(line ?? '', /could not [^\n]*GitHub/);
    assert.match(line ?? '', why);
    assert.doesNotMatch(line ?? '', /\n/);
  };

  for (const [what, gh, why] of [
    [
      'gh cannot reach GitHub',
      () =>
        ghAnswering([
          {
            stdout: '',
            stderr: 'error connecting to api.github.com\ncheck your internet connection\n',
            exitCode: 1,
          },
        ]),
      /error connecting to api\.github\.com/,
    ],
    ['GitHub answers 404', () => answering({ message: 'Not Found' }, 404), /404|Not Found/],
    ['the answer holds no count', () => answering({ status: 'ahead' }), /GitHub/],
    ['the count is negative', () => answering({ status: 'behind', ahead_by: -1 }), /no count/],
  ] as const) {
    it(`says it in one line and keeps the count recorded before when ${what}`, async () => {
      recorded();
      assertSaidInOneLine(await ask(gh().exec), why);
      assert.deepEqual(store.packageBehind(), earlier);
    });
  }

  it('records no count where none was and GitHub cannot be asked', async () => {
    const { exec } = answering({ message: 'Server Error' }, 500);
    assertSaidInOneLine(await ask(exec), /500|Server Error/);
    assert.equal(store.packageBehind(), undefined);
  });

  it('stops the request when serve stops, says nothing and keeps the count', async () => {
    recorded();
    const stop = new AbortController();
    const given: (AbortSignal | undefined)[] = [];
    const exec: ExecProcess = async (_file, _args, options) => {
      given.push(options.signal);
      stop.abort();
      return { exitCode: null, stdout: '', stderr: '', output: '', killed: 'stopped' };
    };
    assert.equal(await ask(exec, COMMIT, stop.signal), undefined);
    assert.deepEqual(given, [stop.signal]);
    assert.deepEqual(store.packageBehind(), earlier);
  });
});

describe('readPackageBehind', () => {
  it('says the count recorded for the commit of the installed package', () => {
    const line = readPackageBehind(COMMIT, { commit: COMMIT, behind: 41 });
    assert.match(line ?? '', /\b41 commits behind\b/);
    assert.match(line ?? '', INSTALL);
  });

  it('says nothing of a count recorded for another commit', () => {
    assert.equal(readPackageBehind(OTHER, { commit: COMMIT, behind: 41 }), undefined);
  });

  it('says nothing for a recorded count of 0', () => {
    assert.equal(readPackageBehind(COMMIT, { commit: COMMIT, behind: 0 }), undefined);
  });

  it('says nothing where no count was recorded', () => {
    assert.equal(readPackageBehind(COMMIT, undefined), undefined);
  });

  it('says nothing for a package with no commit', () => {
    assert.equal(readPackageBehind(undefined, { commit: COMMIT, behind: 41 }), undefined);
  });
});
