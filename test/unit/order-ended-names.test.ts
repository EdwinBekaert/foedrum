// What serve and its supervisor end of a ticket of the Brewery whose order has another name than
// the one a person ranked it by. In one process, with the shell of the serve tests.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runServe } from '../../src/cli/serve.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { orderKey } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { createSupervisor } from '../../src/engine/supervisor-loop.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  checksFinished,
  firstHead,
  fixPullRequest,
  fixRound,
  OPEN,
  openedOnTap,
  secondHead,
} from '../helpers/open-pull-request.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const append = (store: EventStore, events: readonly Event[]): void =>
  store.withTransaction((tx) => {
    for (const event of events) tx.append(event);
  });

const ended = (store: EventStore): string[] =>
  store
    .eventsAfter(0)
    .flatMap(({ event }) => (event.type === 'order.ended' ? [orderKey(event.order)] : []));

const BY_ALIAS = { issue: 12, repo: 'acme/brewery' };
const rankedByAlias = eventBuilders['order.ranked']({ order: BY_ALIAS, by: 'ann' });

describe("a person's rank of a ticket of the Brewery by an alias, its batch ordered by its number", () => {
  const f = serveFixture();

  it('ends once the pull request of the batch merged, as serve sees it', async () => {
    append(f.store, [rankedByAlias]);
    let now = t0.getTime();
    let waits = 0;
    const shell = f.shell({
      clock: () => new Date(now),
      wait: async (ms) => {
        now += Math.max(ms, 60_000);
        const [pull] = f.api.pulls;
        if (pull !== undefined && pull.merged === undefined && f.types().includes('batch.on_tap')) {
          f.api.merge('acme/web', pull.number, {
            sha: 'd'.repeat(40),
            at: shell.clock().toISOString(),
          });
        }
        if (f.types().includes('pull_request.ended') || ++waits > 60) f.controller.abort();
      },
    });

    assert.equal(await runServe(f.setup, shell), 0, f.lines.join('\n'));

    assert.ok(f.types().includes('pull_request.ended'), f.lines.join('\n'));
    assert.deepEqual(ended(f.store), ['acme/brewery#12']);
  });

  it('ends once the supervisor ends a stuck batch whose pull request merged', async () => {
    const store = openSqliteEventStore(':memory:');
    const recipes = fakeRecipes({
      ale: fakeRecipe({
        steps: ['plan', OPEN],
        actions: { [OPEN]: 'openPullRequest' },
        routes: { [OPEN]: { pull_request: 'plan' } },
        maxRounds: 1,
        pullRequests: [],
      }),
    });
    try {
      append(store, [
        ...openedOnTap().map((event) =>
          event.type === 'batch.ordered' ? { ...event, order: { issue: 12 } } : event,
        ),
        checksFinished('b1', firstHead),
        ...fixRound('b1', firstHead, secondHead),
        eventBuilders['batch.stuck']({
          at: t0.toISOString(),
          batchId: 'b1',
          reason: {
            kind: 'pull_request_failed',
            stepId: OPEN,
            pullRequest: fixPullRequest,
            head: secondHead,
            rounds: 1,
            failed: [{ name: 'ci / test', conclusion: 'failure' }],
            more: 0,
          },
          options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        }),
        rankedByAlias,
        eventBuilders['pull_request.ended']({
          batchId: 'b1',
          pullRequest: fixPullRequest,
          state: 'merged',
        }),
      ]);

      await createSupervisor({
        store,
        stateBranch: { flush: async () => ({ kind: 'unchanged' }) },
        recipes,
        brewery: 'Acme/Brewery',
        progress: { progress: () => undefined },
        clock: () => t0,
      }).tick();

      assert.deepEqual(ended(store), ['acme/brewery#12']);
    } finally {
      store.close();
    }
  });
});
