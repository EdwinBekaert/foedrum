// The recorded reviews of a pull request someone else pushed to: the intake pass goes on reading
// them, so that one dismissed since is cleared, and none sends the batch back. The command log is
// the real one on a store in memory.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { type ReadReview, recordReviews } from '../../src/engine/pr-reviews.ts';
import { pullRequestProblem } from '../../src/engine/pull-request-fix.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { AskedReview, Event } from '../../src/schemas/events.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  baseChecked,
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
  pushed,
  secondHead,
} from '../helpers/open-pull-request.ts';

const recipes = fakeRecipes({
  ale: fakeRecipe({
    steps: ['plan', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    routes: { [OPEN]: { pull_request: 'plan' } },
    maxRounds: 2,
    pullRequests: [],
  }),
});

/** `b1` on tap with review 81, `fields` over it, recorded. */
const reviewed = (fields: Partial<AskedReview> = {}): Event[] => [
  ...openedOnTap(),
  eventBuilders['pull_request.reviews_read']({
    batchId: 'b1',
    pullRequest: fixPullRequest,
    reviews: [{ id: 81, by: 'ada', commit: firstHead, body: '', comments: [], ...fields }],
  }),
];
/** Someone else's push to the branch, as a base check finds it. */
const pushedOver = baseChecked('b1', firstHead, undefined, { branchMoved: secondHead });

const read = (id: number, state = 'CHANGES_REQUESTED'): ReadReview => ({
  id,
  by: 'ada',
  state,
  commit: firstHead,
  body: 'Rename it.',
});

describe('the intake pass on a pull request someone else pushed to', () => {
  let store: EventStore | undefined;
  afterEach(() => store?.close());

  /** One pass over a log of `events`, whose pull request has the reviews `listed` on GitHub. */
  const passOver = async (events: readonly Event[], listed: readonly ReadReview[]) => {
    store = openSqliteEventStore(':memory:');
    const opened = store;
    opened.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
    const log = createCommandLog({ store: opened, recipes });
    const calls: string[] = [];
    await recordReviews(
      {
        log,
        reader: {
          reviews: async () => {
            calls.push('reviews');
            return listed;
          },
          comments: async () => ({ comments: [] }),
        },
        clock: () => new Date('2026-10-15T12:00:00.000Z'),
        users: ['ada'],
        self: 'foedrum-bot',
        failed: (what) => assert.fail(what),
      },
      new AbortController().signal,
    );
    const batch = log.state().batches.get('b1') ?? assert.fail('no batch b1');
    return {
      calls,
      ids: batch.pullRequestReviews?.[fixPullRequest]?.reviews.map(({ id }) => id),
      problem: pullRequestProblem(log.state(), batch),
    };
  };

  it('holds on while its person asks again in a newer review, which sends nothing back', async () => {
    const after = await passOver([...reviewed(), pushedOver], [read(81), read(82)]);
    assert.deepStrictEqual(after, { calls: ['reviews'], ids: [82], problem: undefined });
  });

  it('reads nothing where only the note of a send-back waits', async () => {
    const after = await passOver([...reviewed({ via: 'plugin' }), pushedOver], []);
    assert.deepStrictEqual(after.calls, []);
  });

  it('reads nothing of one that has ended', async () => {
    const ended = eventBuilders['pull_request.ended']({
      batchId: 'b1',
      pullRequest: fixPullRequest,
      state: 'closed',
    });
    const after = await passOver([...reviewed(), pushedOver, ended], [read(81, 'DISMISSED')]);
    assert.deepStrictEqual(after.calls, []);
  });

  it('reads nothing where the latest push pushed nothing and no one else pushed', async () => {
    const empty = pushed('b1', firstHead, 2, { empty: true });
    const after = await passOver([...reviewed(), empty], [read(81, 'DISMISSED')]);
    assert.deepStrictEqual(after.calls, []);
  });
});
