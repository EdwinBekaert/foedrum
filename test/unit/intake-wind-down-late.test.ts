// A wind-down that comes while an intake pass is underway (ADR 0472): the pass ordered a batch and
// waits for the tick, a person winds the Brewery down, and the pass routes nothing when it goes on.
// A fake tracker and an in-memory store, no network (ADR 0021).

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createIntake, type TargetTracker } from '../../src/engine/intake.ts';
import type { TargetIssue } from '../../src/engine/issue-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { type FakeGitHub, fakeGitHub } from '../helpers/fake-github.ts';
import { createdOf } from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';
import { windDownCommand } from '../helpers/wind-down.ts';

const brewery = 'alice/brewery';
const now = new Date('2026-10-26T12:00:00.000Z');
const recipes = fakeRecipes({ half: fakeRecipe({ steps: ['plan'] }) });

const labelled = (number: number): TargetIssue => ({
  number,
  state: 'open',
  pullRequest: false,
  labels: ['recipe:half'],
  milestone: undefined,
  assignees: [],
  author: 'alice',
  created: new Date(Date.UTC(2026, 9, 26, 10, number)).toISOString(),
  blockedBy: 0,
});
const tracker: TargetTracker = {
  issues: async (repo) => (repo === brewery ? [labelled(12)] : []),
  pullRequest: async () => 'open',
  labelsAdded: addedByAuthor(() => []),
  blockers: blockersNotRead,
};

describe('an intake pass underway when a wind-down comes (ADR 0472)', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const poll = (ordered: () => Promise<void>) =>
    createIntake({
      log,
      brewery,
      tracker,
      claims: fakeGitHub().host,
      claimant: { brewery, login: 'alice' },
      authors: ['alice'],
      repositories: [],
      capacity: 5,
      clock: () => now,
      report: () => {},
      ordered,
    }).poll();
  const lanes = () => [...log.state().batches.values()].map(({ id, lane }) => `${id} ${lane.kind}`);

  it('routes no batch it ordered before the wind-down, while the tick was awaited', async () => {
    await poll(async () => {
      assert.deepStrictEqual(lanes(), ['12-1 ordered']);
      assert.equal(log.issue(windDownCommand(), now).kind, 'accepted');
    });
    assert.deepStrictEqual(lanes(), ['12-1 ordered']);
  });

  it('routes the batch it ordered when no wind-down comes: the same pass, the same wait', async () => {
    await poll(async () => {
      assert.deepStrictEqual(lanes(), ['12-1 ordered']);
    });
    assert.deepStrictEqual(lanes(), ['12-1 brewing']);
  });
});

describe('an intake pass that walks its queue when a wind-down comes (ADR 0472)', () => {
  const web = 'acme/web';
  const targetIssue = (number: number, blockedBy: number): TargetIssue => ({
    ...labelled(number),
    labels: ['foedrum'],
    created: createdOf(number),
    blockedBy,
  });
  let store: EventStore;
  let log: CommandLog;
  let github: FakeGitHub;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
    github = fakeGitHub();
  });
  afterEach(() => store.close());

  it('claims no target issue after it: the claim would write on GitHub for an order that is refused', async () => {
    let winding = false;
    const walking: TargetTracker = {
      issues: async (repo) => (repo === web ? [targetIssue(7, 0), targetIssue(8, 1)] : []),
      pullRequest: async () => 'open',
      labelsAdded: addedByAuthor(() => [targetIssue(7, 0), targetIssue(8, 1)]),
      // The read of what blocks #8 is the wait between the walk's check and its claim.
      blockers: async () => {
        winding = log.issue(windDownCommand(), now).kind === 'accepted';
        return [];
      },
    };
    await createIntake({
      log,
      brewery,
      tracker: walking,
      claims: github.host,
      claimant: { brewery, login: 'alice' },
      authors: ['alice'],
      repositories: [{ repo: web, alias: 'web', filter: { labels: ['foedrum'] } }],
      capacity: 5,
      clock: () => now,
      report: () => {},
    }).poll();
    assert.equal(winding, true);
    assert.deepStrictEqual(
      [...log.state().batches.values()].map(({ id }) => id),
      ['web-7'],
    );
    assert.deepStrictEqual([...github.refs.keys()], [`${web}#7`]);
  });
});
