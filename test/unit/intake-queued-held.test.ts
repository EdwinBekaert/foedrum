// What a pass tells of its queue, so a caller drops the issues that left it (#1753): the issues it
// found, and a held issue that left the queue and came back reported held again. Recorded events and
// a fake listing, no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createIntake, type IntakeNotice, type IntakeRepository } from '../../src/engine/intake.ts';
import type { Claimant, TargetIssue } from '../../src/engine/issue-claims.ts';
import type { Limits } from '../../src/engine/limits.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { createdOf } from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';

const brewery = 'alice/brewery';
const now = new Date('2026-10-26T09:00:00.000Z');
const alice: Claimant = { brewery, login: 'alice' };
const recipes = fakeRecipes({ nip: fakeRecipe({ steps: ['plan'] }) });
// One order open at a time: the first issue is ordered and holds the rest.
const oneOpen: Limits = { openOrders: 1, recipe: () => undefined };

const issue = (number: number): TargetIssue => ({
  number,
  state: 'open',
  pullRequest: false,
  labels: ['recipe:nip'],
  milestone: undefined,
  assignees: [],
  author: 'alice',
  created: createdOf(number),
  blockedBy: 0,
});

describe('what an intake pass tells of its queue (#1753)', () => {
  let store: EventStore;
  let notices: IntakeNotice[];
  let queued: string[][];
  let listed: TargetIssue[];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    notices = [];
    queued = [];
    unlistable = [];
    listed = [issue(12), issue(13), issue(14)];
  });
  afterEach(() => store.close());

  const web = 'alice/web';
  // The repositories whose listing fails, the Brewery's by its name.
  let unlistable: string[];
  const pass = (repositories: IntakeRepository[] = []) =>
    createIntake({
      log: createCommandLog({ store, recipes }),
      brewery,
      tracker: {
        issues: async (repo) => {
          if (unlistable.includes(repo)) throw new Error(`no listing of ${repo}`);
          return repo === brewery ? listed : [];
        },
        pullRequest: async () => 'open',
        labelsAdded: addedByAuthor(() => listed),
        blockers: blockersNotRead,
      },
      claims: fakeGitHub().host,
      claimant: alice,
      authors: ['alice'],
      repositories,
      capacity: 5,
      limits: oneOpen,
      clock: () => now,
      report: (notice) => notices.push(notice),
      queued: (found) => queued.push(found.map(({ repo, issue: number }) => `${repo}#${number}`)),
    });
  const held = () => notices.flatMap((notice) => (notice.kind === 'held' ? [notice.issue] : []));

  it('names the issues it found in its queue at each pass, those it held and those it ordered', async () => {
    const intake = pass();
    await intake.poll();
    await intake.poll();
    assert.deepStrictEqual(queued, [
      [`${brewery}#12`, `${brewery}#13`, `${brewery}#14`],
      [`${brewery}#13`, `${brewery}#14`],
    ]);
  });

  it('reports a held issue once while it stays in the queue: regression test', async () => {
    const intake = pass();
    await intake.poll();
    await intake.poll();
    assert.deepStrictEqual(held(), [13, 14]);
  });

  it('reports an issue held again once it left the queue and came back', async () => {
    const intake = pass();
    await intake.poll();
    listed = [issue(12), issue(14)];
    await intake.poll();
    listed = [issue(12), issue(13), issue(14)];
    await intake.poll();
    assert.deepStrictEqual(held(), [13, 14, 13]);
  });

  it('tells nothing of its queue when the Brewery’s listing failed, so the held issues stay held', async () => {
    const intake = pass();
    await intake.poll();
    unlistable = [brewery];
    await intake.poll();
    unlistable = [];
    await intake.poll();
    assert.equal(queued.length, 2, 'the pass that could not list told nothing');
    assert.deepStrictEqual(held(), [13, 14], 'and said nothing held a second time');
  });

  it('tells nothing of its queue when a repository’s listing failed, so the held issues stay held', async () => {
    const intake = pass([{ repo: web, alias: 'web', filter: { labels: ['foedrum'] } }]);
    await intake.poll();
    unlistable = [web];
    await intake.poll();
    unlistable = [];
    await intake.poll();
    assert.equal(queued.length, 2, 'the pass that could not list told nothing');
    assert.deepStrictEqual(held(), [13, 14], 'and said nothing held a second time');
  });
});
