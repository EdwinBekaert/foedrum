// A sub-order's plan records which blockers merged or were dropped, by the number of their Brewery
// issue: a link to an issue of another repository with the same number is no such blocker, so it
// holds the sub-order as any open link does. A fake tracker and a fake GitHub, no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createIntake, type IntakeNotice, type TargetTracker } from '../../src/engine/intake.ts';
import type { Blocker, TargetIssue } from '../../src/engine/issue-claims.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { createdOf } from '../helpers/fake-github-api.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';
import { subOrderDropped } from '../helpers/sub-order-dropped.ts';

const brewery = 'alice/brewery';
const web = 'acme/web';
const routeBy = '2026-11-19T12:00:00.000Z';
const recipes = fakeRecipes({ half: fakeRecipe({ steps: ['plan'] }) });
const pullRequest = 'https://github.com/acme/web/pull/2';

/** An open issue of the Brewery that `foedrum` labels as the intake orders it, blocked by `blockedBy`. */
const issue = (number: number, labels: string[], blockedBy = 0): TargetIssue => ({
  number,
  state: 'open',
  pullRequest: false,
  labels,
  milestone: undefined,
  assignees: [],
  author: 'alice',
  created: createdOf(number),
  blockedBy,
});

/** Order #1 split into sub-orders #2 and #3 of acme/web, #3 blocked by #2. */
const planned = (): Event[] => [
  eventBuilders['batch.ordered']({ batchId: '1-1', order: { issue: 1 }, routeBy }),
  eventBuilders['order.decomposed']({
    batchId: '1-1',
    subOrders: [
      { issue: 2, repo: web },
      { issue: 3, repo: web },
    ],
    dependencies: [{ subOrder: 3, blockedBy: 2, kind: 'code' }],
  }),
  eventBuilders['batch.on_tap']({ batchId: '1-1', pullRequests: [] }),
];

/** Sub-order #2's batch, brewed and merged. */
const mergedTwo = (): Event[] => [
  eventBuilders['batch.ordered']({
    batchId: '2-1',
    order: { issue: 2 },
    parentBatchId: '1-1',
    routeBy,
  }),
  eventBuilders['batch.on_tap']({ batchId: '2-1', pullRequests: [pullRequest] }),
  eventBuilders['pull_request.ended']({ batchId: '2-1', pullRequest, state: 'merged' }),
];

describe('a sub-order and a link to an issue of another repository with the number of its recorded blocker', () => {
  let store: EventStore;
  let log: CommandLog;
  let notices: IntakeNotice[];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    notices = [];
  });
  afterEach(() => store.close());

  const recorded = (...events: Event[]): void => {
    store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
    log = createCommandLog({ store, recipes });
  };

  /** One pass over a listing of #1 and sub-order #3 whose links are `links`; what its notices say held. */
  const pass = async (links: Blocker[]): Promise<{ ordered: string[]; held: string[] }> => {
    const listed = [
      issue(1, ['recipe:half']),
      issue(3, ['recipe:half', 'foedrum:sub-order'], links.length),
    ];
    const tracker: TargetTracker = {
      issues: async (repo) => (repo === brewery ? listed : []),
      pullRequest: async () => 'open',
      labelsAdded: addedByAuthor(() => listed),
      blockers: async () => links,
    };
    const before = [...log.state().batches.keys()];
    await createIntake({
      log,
      brewery,
      tracker,
      claims: fakeGitHub().host,
      claimant: { brewery, login: 'alice' },
      authors: ['alice'],
      repositories: [],
      capacity: 5,
      clock: () => new Date('2026-11-19T09:00:00.000Z'),
      report: (notice) => notices.push(notice),
    }).poll();
    return {
      ordered: [...log.state().batches.keys()].filter((id) => !before.includes(id)),
      held: notices.flatMap((notice) => (notice.kind === 'held' ? [notice.reason] : [])),
    };
  };

  it('holds a sub-order whose recorded blocker merged for the link, open, to the other repository', async () => {
    recorded(...planned(), ...mergedTwo());
    const found = await pass([{ repo: web, number: 2, state: 'open' }]);
    assert.deepStrictEqual(found, { ordered: [], held: ['blocked by acme/web#2 (open)'] });
  });

  it('holds a sub-order whose recorded blocker was dropped for the link, open, to the other repository, which is no dropped one', async () => {
    recorded(...planned(), subOrderDropped(2, 'not needed', '1-1'));
    const found = await pass([{ repo: web, number: 2, state: 'open' }]);
    assert.deepStrictEqual(found, { ordered: [], held: ['blocked by acme/web#2 (open)'] });
  });

  it('starts a sub-order whose recorded blocker was dropped when the link to the other repository is closed', async () => {
    recorded(...planned(), subOrderDropped(2, 'not needed', '1-1'));
    const found = await pass([{ repo: web, number: 2, state: 'closed' }]);
    assert.deepStrictEqual(found, { ordered: ['3-1'], held: [] });
  });
});
