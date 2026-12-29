// `foedrum checkout` in the Barkeeper's session: a read-only checkout of a pull request the Brewery
// opened, at its present head. git, claude and GitHub are fakes: no process starts.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append } from '../helpers/barkeeper.ts';
import {
  type BarkeeperSession,
  barkeeperSession,
  type ClaudeStart,
} from '../helpers/barkeeper-session.ts';
import { eventBuilders } from '../helpers/events.ts';
import { checksFinished, openedOnTap, passedCheck } from '../helpers/open-pull-request.ts';

const PULL_REQUEST = 'https://github.com/acme/web/pull/12';
const HEAD = '12'.repeat(20);
const HAND_HEAD = '34'.repeat(20);

const opened: BarkeeperSession[] = [];
afterEach(() => {
  for (const each of opened.splice(0)) each.remove();
});

/** A session over a Brewery whose log holds the open pull request, and `more`. */
const session = (more: readonly Event[] = []): BarkeeperSession => {
  const made = barkeeperSession();
  opened.push(made);
  const store = openSqliteEventStore(join(made.brewery, '.foedrum', 'index.db'));
  append(store, [...openedOnTap('b1', 'ale', HEAD, PULL_REQUEST), ...more]);
  store.close();
  return made;
};

/** Runs `foedrum checkout <target>` while claude runs. */
const checkedOut = async (barkeeper: BarkeeperSession, target = 'web#12') => {
  let seen: { exitCode: number; stdout: string; stderr: string; start: ClaudeStart } | undefined;
  await barkeeper.open({
    during: async (start) => {
      seen = { ...(await barkeeper.command(['checkout', target], start.env)), start };
    },
  });
  assert.ok(seen);
  return seen;
};

const headCheckouts = (barkeeper: BarkeeperSession, sha: string) =>
  barkeeper.made.filter((each) => each.sha === sha);

describe("a head checkout in the Barkeeper's session", () => {
  it('the Barkeeper reads an open pull request in a read-only checkout at its head', async () => {
    const barkeeper = session();
    const result = await checkedOut(barkeeper);

    assert.equal(result.exitCode, 0, result.stderr);
    const [checkout, ...others] = headCheckouts(barkeeper, HEAD);
    assert.ok(checkout, result.stdout);
    assert.deepEqual(others, []);
    assert.equal(checkout.repo, 'acme/web');
    assert.ok(result.stdout.includes(checkout.path), result.stdout);
    assert.ok(result.stdout.includes(HEAD), result.stdout);
    const readable = result.start.settings.permissions?.additionalDirectories ?? [];
    assert.ok(
      readable.some((folder) => `${checkout.path}${sep}`.startsWith(`${resolve(folder)}${sep}`)),
      `${checkout.path} is in none of ${readable.join(', ')}`,
    );
  });

  it('is removed with the other checkouts when the session ends', async () => {
    const barkeeper = session();
    const result = await checkedOut(barkeeper);

    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(headCheckouts(barkeeper, HEAD).length, 1);
    assert.deepEqual(
      barkeeper.made.filter(({ path }) => existsSync(path)),
      [],
    );
    assert.deepEqual([...barkeeper.checkouts.keys()], []);
  });

  it('holds the head someone else pushed, once the log has read it', async () => {
    const barkeeper = session([checksFinished('b1', HAND_HEAD, [passedCheck], PULL_REQUEST)]);
    barkeeper.unfetched.add(HAND_HEAD);
    const result = await checkedOut(barkeeper);

    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(headCheckouts(barkeeper, HAND_HEAD).length, 1);
    assert.ok(result.stdout.includes(HAND_HEAD), result.stdout);
  });

  it('is not made when the head cannot be fetched, and says why', async () => {
    const barkeeper = session([checksFinished('b1', HAND_HEAD, [passedCheck], PULL_REQUEST)]);
    barkeeper.unfetched.add(HAND_HEAD);
    let result: { exitCode: number; stderr: string } | undefined;
    await barkeeper.open({
      during: async (start) => {
        barkeeper.failing.fetch.add('web');
        result = await barkeeper.command(['checkout', 'web#12'], start.env);
      },
    });

    assert.notEqual(result?.exitCode, 0);
    assert.match(result?.stderr ?? '', /could not read from remote repository/);
    assert.deepEqual(headCheckouts(barkeeper, HAND_HEAD), []);
  });

  it('is not made of a pull request that merged', async () => {
    const barkeeper = session([
      eventBuilders['pull_request.ended']({
        batchId: 'b1',
        pullRequest: PULL_REQUEST,
        state: 'merged',
      }),
    ]);
    const result = await checkedOut(barkeeper);

    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /merged/);
    assert.deepEqual(headCheckouts(barkeeper, HEAD), []);
  });

  it("is made only in the Barkeeper's session", async () => {
    const barkeeper = session();
    const result = await barkeeper.command(['checkout', 'web#12'], {
      PATH: '/made-up/bin',
      HOME: barkeeper.home,
    });

    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /Barkeeper's session/i);
    assert.deepEqual(barkeeper.made, []);
  });

  it('is not made of a pull request the Brewery did not open', async () => {
    const barkeeper = session();
    const result = await checkedOut(barkeeper, 'web#99');

    assert.notEqual(result.exitCode, 0, result.stdout);
    assert.match(result.stderr, /no pull request the Brewery opened/);
    assert.equal(barkeeper.made.length, 2);
  });
});
