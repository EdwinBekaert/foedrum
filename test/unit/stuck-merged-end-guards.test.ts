// A Stuck batch goes on tap, and so ends as merged, only once every pull request it was sent back
// from merged (#316): the `end_merged` command and the admission of `batch.on_tap` from Stuck each
// refuse a batch whose pull request is open, closed, or never sent it back.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { admit } from '../../src/engine/admit.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { fold } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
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

const now = new Date('2026-10-15T12:00:00.000Z');
const recipes = fakeRecipes({
  ale: fakeRecipe({
    steps: ['plan', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    routes: { [OPEN]: { pull_request: 'plan' } },
    maxRounds: 1,
    pullRequests: [],
  }),
});

const stuck = eventBuilders['batch.stuck']({
  at: now.toISOString(),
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
  remindAt: '2026-10-17T10:00:00.000Z',
});
const ended = (state: 'merged' | 'closed'): Event =>
  eventBuilders['pull_request.ended']({
    batchId: 'b1',
    pullRequest: fixPullRequest,
    state,
  });
const onTap = eventBuilders['batch.on_tap']({ batchId: 'b1', pullRequests: [fixPullRequest] });

/** Batch b1 sent back from its pull request once, and Stuck on it. */
const sentBackAndStuck: Event[] = [
  ...openedOnTap(),
  checksFinished('b1', firstHead),
  ...fixRound('b1', firstHead, secondHead),
  stuck,
];
/** Batch b1 Stuck on its pull request at the first push: it was never sent back. */
const stuckAtFirst: Event[] = [...openedOnTap(), checksFinished('b1', firstHead), stuck];

describe('a Stuck batch ends as merged only once its pull requests merged (#316)', () => {
  let store: EventStore | undefined;
  afterEach(() => {
    store?.close();
    store = undefined;
  });
  const logOf = (events: readonly Event[]) => {
    store = openSqliteEventStore(':memory:');
    const opened = store;
    opened.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
    return createCommandLog({ store: opened, recipes });
  };
  const refusal = (events: readonly Event[]): string => {
    const decision = logOf(events).issue({ kind: 'end_merged', batchId: 'b1' }, now);
    assert.equal(decision.kind, 'refused');
    return decision.kind === 'refused' ? decision.reason : '';
  };
  const reason = /is not Stuck with every pull request it was sent back from merged/;

  it('refuses the end while its pull request is open', () => {
    assert.match(refusal(sentBackAndStuck), reason);
  });

  it('refuses the end of a pull request closed without merging', () => {
    assert.match(refusal([...sentBackAndStuck, ended('closed')]), reason);
  });

  it('refuses the end of a batch that was never sent back from its pull request', () => {
    assert.match(refusal([...stuckAtFirst, ended('merged')]), reason);
  });

  it('refuses the end of a batch that is not Stuck, though its pull request merged', () => {
    assert.match(refusal([...openedOnTap(), ended('merged')]), reason);
  });

  it('admits going on tap from Stuck once its pull request merged, and no sooner', () => {
    const admitted = (events: readonly Event[]): boolean =>
      admit(fold([...events]), [onTap]).kind === 'accepted';
    assert.equal(admitted([...sentBackAndStuck, ended('merged')]), true);
    assert.equal(admitted(sentBackAndStuck), false);
    assert.equal(admitted([...sentBackAndStuck, ended('closed')]), false);
    assert.equal(admitted([...stuckAtFirst, ended('merged')]), false);
  });
});
