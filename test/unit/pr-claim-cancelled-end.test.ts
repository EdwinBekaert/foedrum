// The intake no longer reads the pull request a person's cancel released: the claim is released at
// once, so a later end would only change the words of the release. A fake tracker; no network.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { createIntake, type TargetTracker } from '../../src/engine/intake.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { blockersNotRead } from '../helpers/blockers.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeGitHub } from '../helpers/fake-github.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { addedByAuthor } from '../helpers/labels-added.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';

const brewery = 'alice/brewery';
const now = new Date('2026-10-26T12:00:00.000Z');
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan'] }) });
const url = 'https://github.com/acme/web/pull/7';

describe('the intake and a claimed pull request whose batch a person cancelled', () => {
  let store: EventStore;
  let asked: string[];

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    asked = [];
  });
  afterEach(() => store.close());

  const tracker: TargetTracker = {
    issues: async () => [],
    pullRequest: async (pullRequest) => {
      asked.push(pullRequest);
      return 'merged';
    },
    labelsAdded: addedByAuthor(() => []),
    blockers: blockersNotRead,
  };
  const poll = async (cancelled: boolean): Promise<void> => {
    store.withTransaction((tx) => {
      tx.append(
        eventBuilders['batch.ordered']({
          batchId: 'web-7',
          order: { issue: 7, repo: 'acme/web' },
          routeBy: '2026-10-26T13:00:00.000Z',
          claimedPullRequest: claimOrigin(),
        }),
      );
    });
    const log = createCommandLog({ store, recipes });
    if (cancelled) log.issue({ kind: 'cancel', batchId: 'web-7', by: 'ada', via: 'terminal' }, now);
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
    }).poll();
  };

  it('reads a merged pull request of a batch that is not cancelled', async () => {
    await poll(false);
    assert.deepStrictEqual(asked, [url]);
  });

  it('reads no pull request of a cancelled batch', async () => {
    await poll(true);
    assert.deepStrictEqual(asked, []);
  });
});
