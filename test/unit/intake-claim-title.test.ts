// A real intake pass while a claim opens its Brewery issue: the pass leaves the claimed target
// issue out of its queue, since a claimed batch holds it, but still reads its title from the
// listing, so a Brewery issue of the claimant with another title is ordered and one titled as the
// target issue is held back (ADR 1381). Recorded events and a fake tracker, no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createIntake, type TargetTracker } from '../../src/engine/intake.ts';
import type { TargetIssue } from '../../src/engine/issue-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';

const brewery = 'alice/brewery';
const web = 'acme/web';
const now = new Date('2026-10-26T12:00:00.000Z');
const claimedAt = '2026-10-26T09:00:00.000Z';
const routeBy = '2026-10-26T13:00:00.000Z';
const targetTitle = 'Add a --json flag';
const recipes = fakeRecipes({ half: fakeRecipe({ steps: ['plan'] }) });
const repository = { repo: web, alias: 'web', filter: { labels: ['foedrum'] } };

/** The claim's target issue as the repository's listing gives it, with its title. */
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
  created: '2026-10-26T10:30:00.000Z',
  blockedBy: 0,
  title,
});

describe('a real intake pass while a claim opens its Brewery issue (ADR 1381)', () => {
  let store: EventStore;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    // The claim of acme/web#7 is Ordered and has no Brewery issue recorded.
    store.withTransaction((tx) => {
      tx.append(
        eventBuilders['batch.ordered']({
          batchId: 'web-7',
          order: { issue: 7, repo: web },
          routeBy,
          at: claimedAt,
        }),
      );
    });
  });
  afterEach(() => store.close());

  /** The batches the pass of one `brewery` listing ordered for Brewery issues, by id. */
  const orderedFor = async (...issues: TargetIssue[]): Promise<string[]> => {
    const log = createCommandLog({ store, recipes });
    const tracker: TargetTracker = {
      issues: async (repo) => (repo === brewery ? issues : repo === web ? [target] : []),
      pullRequest: async () => 'open',
      labelsAdded: addedByAuthor((repo) => (repo === brewery ? issues : [])),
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
    return [...log.state().batches.keys()].filter((id) => id !== 'web-7');
  };

  it('orders a Brewery issue of the claimant created after the claim and titled otherwise than its target issue', async () => {
    assert.deepStrictEqual(await orderedFor(writtenAfterClaim(30, 'Plan the release')), ['30-1']);
  });

  it('orders none created after the claim and titled as its target issue: regression test', async () => {
    assert.deepStrictEqual(await orderedFor(writtenAfterClaim(31, targetTitle)), []);
  });
});
