// The command log of a batch On tap whose failing checks a round judged, on a store in memory, and
// the commands the supervisor's tick would issue for it (#1177, ADR 0432). The recipe is the
// ale of one step and the openPullRequest action, with two rounds.

import assert from 'node:assert/strict';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { planTick } from '../../src/engine/supervisor.ts';
import type { Event } from '../../src/schemas/events.ts';
import { fakeRecipe, fakeRecipes } from './fake-recipes.ts';
import { OPEN } from './open-pull-request.ts';

export const judgedNow = new Date('2026-10-15T12:00:00.000Z');

const recipes = fakeRecipes({
  ale: fakeRecipe({
    steps: ['plan', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    routes: { [OPEN]: { pull_request: 'plan' } },
    maxRounds: 2,
    pullRequests: [],
  }),
});

/** A command log over `events` on a store of its own, and the store to close. */
export const judgedLog = (events: readonly Event[]): { log: CommandLog; store: EventStore } => {
  const store = openSqliteEventStore(':memory:');
  store.withTransaction((tx) => {
    for (const event of events) tx.append(event);
  });
  return { log: createCommandLog({ store, recipes }), store };
};

/** The commands one supervisor tick gives for `log`. */
export const tickOf = (log: CommandLog) =>
  planTick({
    state: log.state(),
    due: [],
    expiredLeases: [],
    progress: { progress: () => undefined },
    recipes,
    now: judgedNow,
  }).commands;

/** Records the checks `event` the way a pass does, which the log accepts. */
export const recorded = (log: CommandLog, event: Event): void => {
  assert.ok(
    event.type === 'pull_request.checks_pending' || event.type === 'pull_request.checks_finished',
  );
  assert.equal(log.issue({ kind: 'record', event }, judgedNow).kind, 'accepted');
};
