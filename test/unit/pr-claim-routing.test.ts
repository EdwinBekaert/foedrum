// The intake routes the batch of a claimed pull request (`foedrum pr`) to the recipe that reviews
// it, whatever recipe label its Brewery issue carries: the label is copied from a pull request
// someone else opened. A fake tracker and recorded events; no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createIntake, type IntakeNotice, type TargetTracker } from '../../src/engine/intake.ts';
import type { TargetIssue } from '../../src/engine/issue-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';

const brewery = 'alice/brewery';
const now = new Date('2026-10-26T12:00:00.000Z');
const routeBy = '2026-10-26T13:00:00.000Z';
const recipes = fakeRecipes({
  pint: fakeRecipe({ steps: ['plan'] }),
  stout: fakeRecipe({ steps: ['plan'] }),
  'guest-tasting': fakeRecipe({ steps: ['review'] }),
});
const order = { issue: 7, repo: 'acme/web' };
// The number of the Brewery issue the claim opened, which is not the pull request's.
const BREWERY_ISSUE = 12;

const breweryIssue = (labels: readonly string[]): TargetIssue => ({
  number: BREWERY_ISSUE,
  state: 'open',
  pullRequest: false,
  labels,
  milestone: undefined,
  assignees: [],
  author: 'alice',
  created: now.toISOString(),
  blockedBy: 0,
});

describe('the intake routes the batch of a claimed pull request to the recipe that reviews it', () => {
  let store: EventStore;
  let log: CommandLog;
  let notices: IntakeNotice[];
  let listed: TargetIssue[];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    notices = [];
    listed = [];
  });
  afterEach(() => store.close());

  const tracker: TargetTracker = {
    issues: async () => listed,
    pullRequest: async () => 'open',
    labelsAdded: addedByAuthor(() => []),
    blockers: blockersNotRead,
  };
  /** Orders web-7 with its Brewery issue open, as the claim effects leave it. */
  const ordered = (claimed: boolean): void => {
    store.withTransaction((tx) => {
      tx.append(
        eventBuilders['batch.ordered']({
          batchId: 'web-7',
          order,
          routeBy,
          ...(claimed ? { claimedPullRequest: claimOrigin() } : {}),
        }),
      );
      tx.append(
        eventBuilders['effect.applied']({ key: '["web-7","order.issue"]', result: BREWERY_ISSUE }),
      );
    });
    log = createCommandLog({ store, recipes });
  };
  const poll = () =>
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
      report: (notice) => notices.push(notice),
    }).poll();
  const chosen = () =>
    store
      .eventsAfter(0)
      .map(({ event }) => event)
      .filter((event) => event.type === 'batch.recipe_chosen')
      .map(({ recipe, source }) => ({ recipe, source }));

  it('routes it to guest-tasting though its Brewery issue carries another recipe label', async () => {
    ordered(true);
    listed = [breweryIssue(['recipe:pint'])];
    await poll();
    assert.deepStrictEqual(chosen(), [{ recipe: 'guest-tasting', source: 'router' }]);
  });

  it('routes it to guest-tasting though its Brewery issue carries two recipe labels', async () => {
    ordered(true);
    listed = [breweryIssue(['recipe:pint', 'recipe:stout'])];
    await poll();
    assert.deepStrictEqual(chosen(), [{ recipe: 'guest-tasting', source: 'router' }]);
    assert.deepStrictEqual(
      notices.filter((notice) => notice.kind === 'unrouted'),
      [],
    );
  });

  it('routes it to guest-tasting when its Brewery issue carries no recipe label', async () => {
    ordered(true);
    listed = [breweryIssue([])];
    await poll();
    assert.deepStrictEqual(chosen(), [{ recipe: 'guest-tasting', source: 'router' }]);
  });

  it('routes it to guest-tasting though the Brewery default recipe cannot run, saying why', async () => {
    ordered(true);
    listed = [breweryIssue([])];
    const refusal = 'it has one recipe to offer, half';
    await createIntake({
      log,
      brewery,
      tracker,
      claims: fakeGitHub().host,
      claimant: { brewery, login: 'alice' },
      authors: ['alice'],
      repositories: [],
      capacity: 5,
      clock: () => now,
      report: (notice) => notices.push(notice),
      defaultRecipe: { name: 'half', refusal },
    }).poll();
    assert.deepStrictEqual(
      store
        .eventsAfter(0)
        .map(({ event }) => event)
        .filter((event) => event.type === 'batch.recipe_chosen')
        .map(({ recipe, reason }) => ({ recipe, reason })),
      [{ recipe: 'guest-tasting', reason: 'the recipe that reviews a claimed pull request' }],
    );
    assert.deepStrictEqual(
      notices.filter((notice) => notice.kind === 'unrouted'),
      [],
    );
  });

  it('leaves it ordered while its Brewery issue is not listed', async () => {
    ordered(true);
    await poll();
    assert.deepStrictEqual(chosen(), []);
  });

  it('regression: the batch of a claimed issue is routed by its label', async () => {
    ordered(false);
    listed = [breweryIssue(['recipe:pint'])];
    await poll();
    assert.deepStrictEqual(chosen(), [{ recipe: 'pint', source: 'label' }]);
  });
});
