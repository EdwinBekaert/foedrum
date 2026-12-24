// The edges of the intake's own order of a Dependabot bump: a listing that fails, a pull request
// that is no longer open, claims that fail, and a wind-down or a deadline that comes while a pass
// reads or claims. The intake alone over fake reads, a fake claim host and an in-memory store; no
// process and no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { BumpOrderReads, ListedBump, ReadBump } from '../../src/engine/bump-orders.ts';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import {
  createIntake,
  type IntakeNotice,
  type IntakeOptions,
  type TargetTracker,
} from '../../src/engine/intake.ts';
import type { Claimant } from '../../src/engine/issue-claims.ts';
import { PULL_REQUEST_RECIPE } from '../../src/engine/pull-request-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { bumpFacts, DEPENDABOT } from '../helpers/bump-facts.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';
import { windDownCommand } from '../helpers/wind-down.ts';

const web = 'acme/web';
const api = 'acme/api';
const now = new Date('2026-12-18T09:00:00.000Z');
const alice: Claimant = { brewery: 'alice/brewery', login: 'alice' };
const recipes = fakeRecipes({ [PULL_REQUEST_RECIPE]: fakeRecipe({ steps: ['taste'] }) });
const repositories: IntakeOptions['repositories'] = [
  { repo: web, alias: 'web', filter: { labels: ['foedrum'] } },
  { repo: api, alias: 'api', filter: { labels: ['foedrum'] } },
];

const tracker: TargetTracker = {
  issues: async () => [],
  pullRequest: async () => 'open',
  labelsAdded: addedByAuthor(() => []),
  blockers: blockersNotRead,
};

const listed = (number: number): ListedBump => ({
  number,
  author: DEPENDABOT,
  head: `${number}`.padStart(40, 'a'),
});
const read = (number: number, more: Partial<ReadBump> = {}): ReadBump & { branch: string } => ({
  state: 'open',
  head: listed(number).head,
  branch: 'dependabot/npm_and_yarn/zod-4',
  base: 'main',
  author: DEPENDABOT,
  facts: bumpFacts(),
  ...more,
});

describe('createIntake: the order of a Dependabot bump', () => {
  let store: EventStore;
  let log: CommandLog;
  let github: ReturnType<typeof fakeGitHub>;
  let notices: IntakeNotice[];
  let asked: string[];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    github = fakeGitHub();
    notices = [];
    asked = [];
  });
  afterEach(() => store.close());

  /** The reads of `lists`, by repository, and of `pulls`, by number; an Error is a read that fails. */
  const reads = (
    lists: Record<string, readonly ListedBump[] | Error>,
    pulls: Record<number, ReadBump | (() => ReadBump)>,
  ): BumpOrderReads => ({
    list: async (repo) => {
      asked.push(`list ${repo}`);
      const found = lists[repo];
      if (found instanceof Error) throw found;
      return found ?? [];
    },
    pull: async () => assert.fail('a bump is read with its facts'),
    read: async (_repo, number) => {
      asked.push(`read ${number}`);
      const found = pulls[number];
      if (found === undefined) throw new Error(`no pull request ${number}`);
      return typeof found === 'function' ? found() : found;
    },
  });
  const intake = (bumps: BumpOrderReads, options: Partial<IntakeOptions> = {}) =>
    createIntake({
      log,
      tracker,
      claims: github.host,
      claimant: alice,
      authors: ['alice'],
      repositories,
      capacity: 5,
      clock: () => now,
      report: (notice) => notices.push(notice),
      bumps: { reads: bumps, repositories },
      ...options,
    });
  const ids = () => [...log.state().batches.keys()];

  it('reports a listing that fails, and goes on with the next repository', async () => {
    const lists = { [web]: new Error('502 listing'), [api]: [listed(3)] };
    await intake(reads(lists, { 3: read(3) })).poll();
    assert.deepStrictEqual(ids(), ['api-3']);
    const failed = notices.filter((notice) => notice.kind === 'failed');
    assert.deepStrictEqual(
      failed.map((notice) => notice.what),
      ['listing the pull requests of acme/web'],
    );
  });

  it('orders nothing of a pull request that GitHub says is no longer open', async () => {
    const lists = { [web]: [listed(7)] };
    await intake(reads(lists, { 7: read(7, { state: 'merged' }) })).poll();
    assert.deepStrictEqual(asked, ['list acme/web', 'read 7', 'list acme/api']);
    assert.deepStrictEqual(ids(), []);
    assert.equal(github.refs.size, 0);
  });

  it('claims no more of a repository whose claim fails, says so once, and goes on with the next', async () => {
    const claims = {
      ...github.host,
      create: async (repo: string, number: number, message: string) => {
        if (repo === web) throw new Error('502 claiming');
        return github.host.create(repo, number, message);
      },
    };
    const lists = { [web]: [listed(7), listed(8)], [api]: [listed(3)] };
    await intake(reads(lists, { 3: read(3), 7: read(7), 8: read(8) }), { claims }).poll();
    assert.deepStrictEqual(ids(), ['api-3']);
    assert.deepStrictEqual(
      notices.filter((notice) => notice.kind === 'failed').map((notice) => notice.what),
      ['claiming acme/web#7'],
    );
    assert.equal(asked.includes('read 8'), false, 'the second pull request was not read');
  });

  it('claims and reads no more once a wind-down came while it read a pull request', async () => {
    const lists = { [web]: [listed(7), listed(8)] };
    const winding = () => {
      assert.equal(log.issue(windDownCommand(), now).kind, 'accepted');
      return read(7);
    };
    await intake(reads(lists, { 7: winding, 8: read(8) })).poll();
    assert.deepStrictEqual(asked, ['list acme/web', 'read 7']);
    assert.deepStrictEqual(ids(), []);
    assert.equal(github.refs.size, 0);
  });

  it('orders no more bumps in a pass than the capacity leaves, reads the facts of none it leaves, and orders the next when the capacity grows', async () => {
    const lists = { [web]: [listed(7), listed(8)] };
    const polling = intake(reads(lists, { 7: read(7), 8: read(8) }), { capacity: 1 });
    await polling.poll();
    assert.deepStrictEqual(ids(), ['web-7']);
    assert.deepStrictEqual(asked, ['list acme/web', 'read 7', 'list acme/api']);
    // A changed count reaches the intake as a new one over the same store.
    await intake(reads(lists, { 7: read(7), 8: read(8) }), { capacity: 2 }).poll();
    assert.deepStrictEqual(ids(), ['web-7', 'web-8']);
  });

  it('orders no bump while the capacity is nothing, and reads the facts of none', async () => {
    const lists = { [web]: [listed(7)] };
    await intake(reads(lists, { 7: read(7) }), { capacity: 0 }).poll();
    assert.deepStrictEqual(ids(), []);
    assert.equal(asked.includes('read 7'), false);
  });

  it('orders nothing late when its deadline passed while it claimed', async () => {
    // The claim is held until the poll gave its pass up at the deadline, and lands after it.
    const deadlinePassed = Promise.withResolvers<void>();
    const landed = Promise.withResolvers<void>();
    let claiming = false;
    const claims = {
      ...github.host,
      create: async (repo: string, number: number, message: string) => {
        claiming = true;
        await deadlinePassed.promise;
        const made = await github.host.create(repo, number, message);
        landed.resolve();
        return made;
      },
    };
    const lists = { [web]: [listed(7), listed(8)] };
    const polling = intake(reads(lists, { 7: read(7), 8: read(8) }), { claims, deadlineMs: 1 });
    await polling.poll();
    assert.ok(claiming, 'the deadline passed while the claim was made');
    deadlinePassed.resolve();
    await landed.promise;
    // The fakes answer in microtasks, so in one turn the dead pass does all it still does.
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual([...github.refs.keys()], ['acme/web#7']);
    assert.deepStrictEqual(ids(), []);
    assert.equal(asked.includes('read 8'), false);
  });
});
