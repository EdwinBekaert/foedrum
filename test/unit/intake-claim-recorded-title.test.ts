// The title of a claimed target issue is recorded when the intake claims it, so a later pass that
// no longer lists the target issue (transferred or deleted) still tells a Brewery issue of the
// claimant's that can be the claim's own from one that cannot (ADR 1757). Real passes over a
// recorded log and a fake tracker, no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createIntake, type TargetTracker } from '../../src/engine/intake.ts';
import type { TargetIssue } from '../../src/engine/issue-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';

const brewery = 'alice/brewery';
const web = 'acme/web';
const now = new Date('2026-10-26T12:00:00.000Z');
const targetTitle = 'Add a --json flag';
const recipes = fakeRecipes({ half: fakeRecipe({ steps: ['plan'] }) });
const repository = { repo: web, alias: 'web', filter: { labels: ['foedrum'] } };

const target: TargetIssue = {
  number: 7,
  state: 'open',
  pullRequest: false,
  labels: ['foedrum'],
  milestone: undefined,
  assignees: ['alice'],
  author: 'alice',
  created: '2026-10-25T08:00:00.000Z',
  blockedBy: 0,
  title: targetTitle,
};
/** A recipe-labelled Brewery issue of the claimant's, created after the claim. */
const writtenAfterClaim = (number: number, title: string): TargetIssue => ({
  number,
  state: 'open',
  pullRequest: false,
  labels: ['recipe:half'],
  milestone: undefined,
  assignees: [],
  author: 'alice',
  created: '2026-10-26T12:30:00.000Z',
  blockedBy: 0,
  title,
});

describe('a claim records its target issue title (ADR 1757)', () => {
  let store: EventStore;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  /** One pass of a Brewery that lists `brewed` as its own issues and `listed` in the target repository. */
  const pass = async (
    log: ReturnType<typeof createCommandLog>,
    listed: TargetIssue[],
    brewed: TargetIssue[],
  ): Promise<void> => {
    const tracker: TargetTracker = {
      issues: async (repo) => (repo === brewery ? brewed : repo === web ? listed : []),
      pullRequest: async () => 'open',
      labelsAdded: addedByAuthor((repo) => (repo === brewery ? brewed : listed)),
      blockers: blockersNotRead,
    };
    await createIntake({
      log,
      brewery,
      tracker,
      claims: fakeGitHub().host,
      claimant: { brewery, login: 'alice' },
      authors: ['alice'],
      repositories: [repository],
      capacity: 5,
      clock: () => now,
    }).poll();
  };

  /** The batch ids of the Brewery issues a pass ordered, once the claim of acme/web#7 is recorded. */
  const orderedAfterClaim = async (...brewed: TargetIssue[]): Promise<string[]> => {
    const log = createCommandLog({ store, recipes });
    await pass(log, [target], []);
    assert.equal(log.state().batches.get('web-7')?.claimedTitle, targetTitle);
    // The target issue is no longer listed: it was transferred.
    await pass(log, [], brewed);
    return [...log.state().batches.keys()].filter((id) => id !== 'web-7');
  };

  it('orders a Brewery issue created after the claim with another title once its target issue is not listed', async () => {
    assert.deepStrictEqual(await orderedAfterClaim(writtenAfterClaim(40, 'Fix login')), ['40-1']);
  });

  it('orders none created after the claim and titled as its target issue once that is not listed', async () => {
    assert.deepStrictEqual(await orderedAfterClaim(writtenAfterClaim(41, targetTitle)), []);
  });
});
