// The order of a claimed pull request (`foedrum pr`) through the command log: batch.ordered records
// the head, base and author a person approved, the fold keeps them on the batch, and the batch
// records the end of its own pull request in any lane, and of no other. An in-memory store.

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event, PullRequestOrigin } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { claimOrigin } from '../helpers/pull-request-claim.ts';

const t0 = new Date('2026-10-15T12:00:00.000Z');
const routeBy = '2026-10-15T13:00:00.000Z';
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'] }) });
const origin: PullRequestOrigin = claimOrigin();
const by = { by: 'ada', via: 'terminal' } as const;
const order = { issue: 7, repo: 'acme/web' };
const claimed = 'https://github.com/acme/web/pull/7';
const other = 'https://github.com/acme/web/pull/8';

describe('the order of a claimed pull request', () => {
  let store: EventStore;
  let log: CommandLog;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    log = createCommandLog({ store, recipes });
  });
  afterEach(() => store.close());

  const issue = (command: Parameters<CommandLog['issue']>[0]) => log.issue(command, t0).kind;
  const last = (): Event | undefined => store.eventsAfter(0).at(-1)?.event;
  const orderedAgain = (claimedPullRequest?: PullRequestOrigin) =>
    issue({
      kind: 'order_again',
      batchId: 'web-7',
      order,
      ...by,
      ...(claimedPullRequest === undefined ? {} : { claimedPullRequest }),
    });
  const ended = (pullRequest: string) =>
    issue({
      kind: 'record',
      event: eventBuilders['pull_request.ended']({
        batchId: 'web-7',
        pullRequest,
        state: 'merged',
      }),
    });
  const route = () =>
    issue({ kind: 'route', batchId: 'web-7', recipe: 'pint', reason: 'label', source: 'label' });

  it('records the head, base and author of the claimed pull request on batch.ordered', () => {
    assert.equal(orderedAgain(origin), 'accepted');
    assert.deepStrictEqual(
      last(),
      eventBuilders['batch.ordered']({
        batchId: 'web-7',
        order,
        routeBy,
        at: t0.toISOString(),
        ...by,
        claimedPullRequest: origin,
      }),
    );
  });

  it('keeps the claimed pull request on the folded batch, with its head as it was approved', () => {
    assert.equal(orderedAgain(origin), 'accepted');
    assert.deepStrictEqual(log.state().batches.get('web-7')?.claimedPullRequest, origin);
  });

  it('replays an order that records the claimed pull request to the same batch', () => {
    assert.equal(orderedAgain(origin), 'accepted');
    const replayed = createCommandLog({ store, recipes }).state();
    assert.deepStrictEqual(replayed.batches.get('web-7')?.claimedPullRequest, origin);
  });

  it('records the end of the claimed pull request while the batch is ordered', () => {
    assert.equal(orderedAgain(origin), 'accepted');
    assert.equal(ended(claimed), 'accepted');
    assert.deepStrictEqual(log.state().batches.get('web-7')?.pullRequestEnds, {
      [claimed]: 'merged',
    });
  });

  it('records the end of the claimed pull request while the batch brews', () => {
    assert.equal(orderedAgain(origin), 'accepted');
    assert.equal(route(), 'accepted');
    assert.equal(log.state().batches.get('web-7')?.lane.kind, 'brewing');
    assert.equal(ended(claimed), 'accepted');
    assert.deepStrictEqual(log.state().batches.get('web-7')?.pullRequestEnds, {
      [claimed]: 'merged',
    });
  });

  describe('regression: what stays as it is', () => {
    it('an order of a claimed issue records no pull request', () => {
      assert.equal(orderedAgain(), 'accepted');
      const event = last();
      assert.equal(event?.type === 'batch.ordered' && 'claimedPullRequest' in event, false);
      assert.equal(log.state().batches.get('web-7')?.claimedPullRequest, undefined);
    });

    it('an order replayed from before pull requests were claimed folds with none', () => {
      store.withTransaction((tx) => {
        tx.append(eventBuilders['batch.ordered']({ batchId: 'web-7', order, routeBy }));
      });
      const replayed = createCommandLog({ store, recipes }).state();
      assert.deepStrictEqual(replayed.batches.get('web-7')?.lane, { kind: 'ordered', routeBy });
      assert.equal(replayed.batches.get('web-7')?.claimedPullRequest, undefined);
    });

    it('a batch refuses the end of a pull request it did not claim', () => {
      assert.equal(orderedAgain(origin), 'accepted');
      assert.equal(ended(other), 'refused');
    });

    it('a batch of a claimed issue refuses the end of a pull request while it is ordered', () => {
      assert.equal(orderedAgain(), 'accepted');
      assert.equal(ended(claimed), 'refused');
    });
  });
});
