// What decide says when a wind-down holds the fix round or the rerun of an on-tap batch: the wait
// is for the next serve, not for a continue, unless a person's pause holds it too. An in-memory
// store, no network.

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { answeredRound, checksRoute, doneWith } from '../helpers/answered-round.ts';
import { eventBuilders } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  checksFinished,
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
} from '../helpers/open-pull-request.ts';
import { windDownStarted } from '../helpers/wind-down.ts';

describe('decide on a pull request that a wind-down holds (#1239, ADR 0472)', () => {
  let store: EventStore | undefined;
  afterEach(() => store?.close());
  const recipes = fakeRecipes({
    ale: fakeRecipe({
      steps: ['plan', OPEN],
      actions: { [OPEN]: 'openPullRequest' },
      routes: { [OPEN]: { pull_request: 'plan' } },
      maxRounds: 2,
      pullRequests: [],
    }),
  });
  const failed: Event[] = [
    ...openedOnTap(),
    checksFinished('b1', firstHead),
    ...answeredRound(
      checksRoute(),
      doneWith([{ disposition: 'not-this-changes', why: 'a runner limit' }]),
    ),
  ];
  const logOf = (events: readonly Event[]) => {
    store = openSqliteEventStore(':memory:');
    const opened = store;
    opened.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
    return createCommandLog({ store, recipes });
  };
  const fix = {
    kind: 'fix_pull_request',
    batchId: 'b1',
    pullRequest: fixPullRequest,
    head: firstHead,
    cause: { kind: 'checks' },
  } as const;
  const rerun = {
    kind: 'rerun_checks',
    batchId: 'b1',
    pullRequest: fixPullRequest,
    head: firstHead,
  } as const;
  const now = new Date('2026-10-15T12:00:00.000Z');
  const reasonOf = (decision: ReturnType<ReturnType<typeof logOf>['issue']>): string =>
    decision.kind === 'refused' ? decision.reason : decision.kind;

  it('refuses the fix round until the next serve, without a word of a pause', () => {
    const log = logOf([...failed, windDownStarted()]);
    assert.equal(
      reasonOf(log.issue(fix, now)),
      'the Brewery is winding down: its pull request goes back at the next serve',
    );
  });

  it('refuses the rerun of checks until the next serve, without a word of a pause', () => {
    const log = logOf([...failed, windDownStarted()]);
    assert.equal(
      reasonOf(log.issue(rerun, now)),
      'the Brewery is winding down: its checks run again at the next serve',
    );
  });

  it('says it is paused when a person’s pause holds the batch too', () => {
    const log = logOf([
      ...failed,
      windDownStarted(),
      eventBuilders['order.paused']({ by: 'ann', via: 'terminal' }),
    ]);
    assert.equal(
      reasonOf(log.issue(fix, now)),
      'batch b1 is paused: its pull request goes back once it is continued',
    );
    assert.equal(
      reasonOf(log.issue(rerun, now)),
      'batch b1 is paused: its checks run again once it is continued',
    );
  });
});
