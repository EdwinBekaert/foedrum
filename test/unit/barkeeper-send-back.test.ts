// `foedrum send-back` from the Barkeeper: a pull request the Brewery opened goes back to its batch's
// brewers with a note, in a round as a review that asks for changes starts. Through runCli, the
// supervisor and the command log on a store in memory, with a fake reader of reviews: no process
// starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { routeOf } from '../../src/brewers/attempt-routes.ts';
import { type CliResult, runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { type ReadReview, recordReviews } from '../../src/engine/pr-reviews.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { planTick } from '../../src/engine/supervisor.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append, BARKEEPER, eventsOf, grantsOf, REASON } from '../helpers/barkeeper.ts';
import { issuesConfig, refused, succeeds } from '../helpers/barkeeper-issues.ts';
import { personReview, reviewsRead } from '../helpers/barkeeper-stands.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  fixPullRequest,
  OPEN,
  openedOnTap,
  pushed,
  secondHead,
  step,
} from '../helpers/open-pull-request.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const NOTE = 'Call the flag --as-json, as the order says.';

const recipesWith = (routes: Record<string, Record<string, string>>) =>
  fakeRecipes({
    ale: fakeRecipe({
      steps: ['plan', OPEN],
      actions: { [OPEN]: 'openPullRequest' },
      routes,
      maxRounds: 3,
      pullRequests: [],
    }),
  });
const recipes = recipesWith({ [OPEN]: { pull_request: 'plan' } });

/** Batch b1 on tap with its pull request acme/api#12, and the right to send it back. */
const onTap = (): EventStore => {
  const store = openSqliteEventStore(':memory:');
  append(store, [...openedOnTap(), ...grantsOf(['send-back'])]);
  return store;
};

const sendBack = (store: EventStore, target = 'api#12', loaded = recipes): Promise<CliResult> =>
  runCli(
    ['send-back', target, NOTE, '--reason', REASON],
    storeCliContext(store, loaded, { surface: BARKEEPER, config: () => issuesConfig }),
  );

const logOf = (store: EventStore) => createCommandLog({ store, recipes });

/** What the supervisor would do now. */
const tick = (store: EventStore) =>
  planTick({
    state: logOf(store).state(),
    due: [],
    expiredLeases: [],
    progress: { progress: () => undefined },
    recipes,
    now,
  }).commands;

/** Starts the round that is due, as attempt `attempt` of `plan`; what its brewer reads of it. */
const roundText = (store: EventStore, attempt = 2): string => {
  const [command, ...others] = tick(store);
  assert.deepEqual(others, []);
  assert.equal(command?.kind, 'fix_pull_request');
  const log = logOf(store);
  assert.ok(command);
  const decision = log.issue(command, now);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
  const batch = log.state().batches.get('b1');
  assert.ok(batch);
  const route = routeOf(batch, { batchId: 'b1', stepId: 'plan', attempt }, () => undefined);
  assert.ok(route, 'the round has no route to read');
  return route.text;
};

/** The round of attempt 2 runs to its end: a new head, and on tap again. */
const roundEnds = (store: EventStore): void => {
  const events: Event[] = [
    ...step('b1', 'plan', 2),
    eventBuilders['step.scheduled']({
      batchId: 'b1',
      stepId: OPEN,
      attempt: 2,
      deadlineAt: '2026-10-15T13:00:00.000Z',
    }),
    pushed('b1', secondHead, 2),
    ...step('b1', OPEN, 2, { pullRequest: fixPullRequest }),
    eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests: [fixPullRequest] }),
  ];
  append(store, events);
};

/** One pass of the intake over the pull request's reviews, as GitHub has them: `reviews`. */
const readsReviews = async (store: EventStore, reviews: readonly ReadReview[]): Promise<void> => {
  await recordReviews(
    {
      log: logOf(store),
      reader: {
        reviews: async () => reviews,
        comments: async () => ({ comments: [] }),
      },
      clock: () => now,
      users: [personReview.by],
      self: 'foedrum-bot',
      failed: (what, error) => assert.fail(`${what}: ${String(error)}`),
    },
    new AbortController().signal,
  );
};

const times = (text: string, part: string): number => text.split(part).length - 1;

describe('a pull request the Barkeeper sends back', () => {
  it('a pull request sent back starts a round with the note', async () => {
    const store = onTap();
    assert.deepEqual(tick(store), []);
    succeeds(await sendBack(store));

    const text = roundText(store);
    assert.ok(text.includes(NOTE), text);
    assert.ok(text.includes(fixPullRequest), text);
  });

  it('keeps its note when the next read of GitHub finds no review', async () => {
    const store = onTap();
    succeeds(await sendBack(store));
    await readsReviews(store, []);

    assert.ok(roundText(store).includes(NOTE));
  });

  it('goes back with a review a person submits after it, in one round', async () => {
    const store = onTap();
    succeeds(await sendBack(store));
    await readsReviews(store, [{ ...personReview, id: 81, state: 'CHANGES_REQUESTED' }]);

    const text = roundText(store);
    assert.ok(text.includes(NOTE), text);
    assert.ok(text.includes(personReview.body), text);
  });

  it('goes back with a review recorded before it, in one round', async () => {
    const store = onTap();
    reviewsRead(store);
    succeeds(await sendBack(store));

    const text = roundText(store);
    assert.ok(text.includes(NOTE), text);
    assert.ok(text.includes(personReview.body), text);
  });

  it('goes back once when the same note is sent twice before its round', async () => {
    const store = onTap();
    succeeds(await sendBack(store));
    await sendBack(store);

    assert.equal(times(roundText(store), NOTE), 1);
  });

  it('starts another round when it is sent back again after one', async () => {
    const store = onTap();
    succeeds(await sendBack(store));
    assert.ok(roundText(store).includes(NOTE));
    roundEnds(store);
    assert.deepEqual(tick(store), []);

    succeeds(await sendBack(store));

    assert.ok(roundText(store, 3).includes(NOTE));
  });

  it('a pull request the Brewery did not open is not sent back', async () => {
    const store = onTap();
    const count = eventsOf(store).length;
    // No batch opened #99, and #12 is a batch's in acme/api alone; `other` is no repository here.
    for (const target of ['api#99', 'web#12', 'other#12']) {
      refused(await sendBack(store, target), new RegExp(target.split('#')[0] ?? target));
    }
    assert.equal(eventsOf(store).length, count);
    assert.deepEqual(tick(store), []);
  });

  it('is refused once it merged', async () => {
    const store = onTap();
    append(store, [
      eventBuilders['pull_request.ended']({
        batchId: 'b1',
        pullRequest: fixPullRequest,
        state: 'merged',
      }),
    ]);
    const count = eventsOf(store).length;
    refused(await sendBack(store), /merged|ended|no open|not open/i);
    assert.equal(eventsOf(store).length, count);
  });

  it("is refused where its batch's recipe has no way back, so no note waits unread", async () => {
    const store = onTap();
    const count = eventsOf(store).length;
    refused(await sendBack(store, 'api#12', recipesWith({})), /onPullRequestFail|way back|recipe/i);
    assert.equal(eventsOf(store).length, count);
  });
});
