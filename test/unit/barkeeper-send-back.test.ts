// `foedrum send-back` from the Barkeeper: a pull request the Brewery opened goes back to its batch's
// brewers with a note, in a round as a review that asks for changes starts. Through runCli, the
// supervisor and the command log on a store in memory, with a fake reader of reviews: no process
// starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { routeOf } from '../../src/brewers/attempt-routes.ts';
import { type CliResult, runCli } from '../../src/cli/run.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { Command } from '../../src/engine/decide.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { type ReadReview, recordReviews } from '../../src/engine/pr-reviews.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { planTick } from '../../src/engine/supervisor.ts';
import type { Event } from '../../src/schemas/events.ts';
import { append, BARKEEPER, eventsOf, grantsOf, REASON } from '../helpers/barkeeper.ts';
import { issuesConfig, refused, sendBackRecipes, succeeds } from '../helpers/barkeeper-issues.ts';
import { personReview, reviewsRead } from '../helpers/barkeeper-stands.ts';
import { storeCliContext } from '../helpers/cli-context.ts';
import { eventBuilders } from '../helpers/events.ts';
import {
  failedCheck,
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
  pushed,
  secondHead,
  step,
} from '../helpers/open-pull-request.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const NOTE = 'Call the flag --as-json, as the order says.';
const SECOND_NOTE = 'Name the flag in the help, too.';

const recipes = sendBackRecipes();

/** Batch b1 on tap with its pull request acme/api#12, and the right to send it back. */
const onTap = (): EventStore => {
  const store = openSqliteEventStore(':memory:');
  append(store, [...openedOnTap(), ...grantsOf(['send-back'])]);
  return store;
};

const sendBack = (
  store: EventStore,
  target = 'api#12',
  loaded = recipes,
  note = NOTE,
): Promise<CliResult> =>
  runCli(
    ['send-back', target, note, '--reason', REASON],
    storeCliContext(store, loaded, { surface: BARKEEPER, config: () => issuesConfig }),
  );

const logOf = (store: EventStore, loaded = recipes) => createCommandLog({ store, recipes: loaded });

/** What the supervisor would do now. */
const tick = (store: EventStore, loaded = recipes) =>
  planTick({
    state: logOf(store, loaded).state(),
    due: [],
    expiredLeases: [],
    progress: { progress: () => undefined },
    recipes: loaded,
    now,
  }).commands;

/** Takes what the supervisor would do now, which is to send the pull request back. */
const goesBack = (store: EventStore, loaded = recipes): void => {
  const [command, ...others] = tick(store, loaded);
  assert.deepEqual(others, []);
  assert.equal(command?.kind, 'fix_pull_request');
  assert.ok(command);
  const decision = logOf(store, loaded).issue(command, now);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
};

/** What the brewer of attempt `attempt` of `plan` reads of what sent it back. */
const attemptText = (store: EventStore, attempt: number): string => {
  const batch = logOf(store).state().batches.get('b1');
  assert.ok(batch);
  const route = routeOf(batch, { batchId: 'b1', stepId: 'plan', attempt }, () => undefined);
  assert.ok(route, 'the round has no route to read');
  return route.text;
};

/** Starts the round that is due, as attempt `attempt` of `plan`; what its brewer reads of it. */
const roundText = (store: EventStore, attempt = 2, loaded = recipes): string => {
  goesBack(store, loaded);
  return attemptText(store, attempt);
};

/** Takes a command of the person `bea`, which the log must accept. */
const person = (store: EventStore, command: Record<string, unknown>): void => {
  const typed = { by: 'bea', via: 'terminal', ...command } as unknown as Command;
  const decision = logOf(store).issue(typed, now);
  assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
};

const lane = (store: EventStore) => logOf(store).state().batches.get('b1')?.lane;

/** `foedrum send-back` is refused, saying `saying`, and records and starts nothing. */
const notSentBack = async (store: EventStore, saying: RegExp): Promise<void> => {
  const count = eventsOf(store).length;
  refused(await sendBack(store), saying);
  assert.equal(eventsOf(store).length, count);
  assert.deepEqual(tick(store), []);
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
    refused(
      await sendBack(store, 'api#12', sendBackRecipes({})),
      /onPullRequestFail|way back|recipe/i,
    );
    assert.equal(eventsOf(store).length, count);
  });

  it('sent back while its round runs, the new note goes into the next round', async () => {
    const store = onTap();
    succeeds(await sendBack(store));
    assert.ok(roundText(store).includes(NOTE));

    succeeds(await sendBack(store, 'api#12', recipes, SECOND_NOTE));
    roundEnds(store);

    assert.ok(roundText(store, 3).includes(SECOND_NOTE));
  });

  it("past its rounds it stops the batch, and a person's retry brews the note", async () => {
    const once = sendBackRecipes(undefined, 1);
    const store = onTap();
    succeeds(await sendBack(store, 'api#12', once));
    goesBack(store, once);
    roundEnds(store);
    succeeds(await sendBack(store, 'api#12', once, SECOND_NOTE));
    const scheduled = (): number =>
      eventsOf(store).filter(({ type }) => type === 'step.scheduled').length;
    const rounds = scheduled();

    goesBack(store, once);

    const stopped = lane(store);
    assert.equal(stopped?.kind, 'stuck');
    assert.equal(stopped?.kind === 'stuck' && stopped.reason.kind, 'pull_request_failed');
    assert.equal(scheduled(), rounds);
    person(store, { kind: 'retry', batchId: 'b1' });
    assert.ok(attemptText(store, 3).includes(SECOND_NOTE));
  });

  it("waits out a person's pause with its note", async () => {
    const store = onTap();
    // A batch on tap has no pause of its own to take: the pause of everything holds its rounds.
    person(store, { kind: 'pause' });

    succeeds(await sendBack(store));

    assert.deepEqual(tick(store), []);
    person(store, { kind: 'continue' });
    assert.ok(roundText(store).includes(NOTE));
  });

  it('is refused after a person stopped its batch', async () => {
    const store = onTap();
    succeeds(await sendBack(store));
    goesBack(store);
    append(store, [eventBuilders['step.started']({ batchId: 'b1', stepId: 'plan', attempt: 2 })]);
    person(store, { kind: 'stop', order: { issue: 100 } });
    const count = eventsOf(store).length;

    refused(await sendBack(store, 'api#12', recipes, SECOND_NOTE), /\bbea\b.*stop/i);

    assert.equal(eventsOf(store).length, count);
  });

  it('is refused once a person took its batch over', async () => {
    const store = onTap();
    append(store, [eventBuilders['batch.taken_over']({ batchId: 'b1', by: 'bea' })]);
    const count = eventsOf(store).length;

    refused(await sendBack(store), /\bbea\b.*(took|taken|takeover)/i);

    assert.equal(eventsOf(store).length, count);
  });

  it('is refused where a person skipped what was wrong with it, so no note waits unread', async () => {
    const store = onTap();
    append(store, [
      eventBuilders['batch.stuck']({
        batchId: 'b1',
        reason: {
          kind: 'pull_request_failed',
          stepId: OPEN,
          pullRequest: fixPullRequest,
          head: firstHead,
          rounds: 1,
          failed: [{ name: failedCheck.name, conclusion: failedCheck.conclusion }],
          more: 0,
        },
        options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
        at: now.toISOString(),
      }),
    ]);
    person(store, { kind: 'skip', batchId: 'b1' });
    assert.equal(lane(store)?.kind, 'on_tap');

    await notSentBack(store, /skip|left/i);
  });
});
