// A failing check on a batch's open pull request that its brewer judged not this change's, with no
// commit (#1177, ADR 0432, ADR 0219): the engine reruns the failed check once and the batch stays
// On tap; the same check failing again on the same head stops the batch with that reason. The
// command log is the real one on a store in memory, and no test reaches GitHub (ADR 0021).

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { type CommandLog, createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import type { Batch } from '../../src/engine/fold.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { renderStatus } from '../../src/engine/status-comment.ts';
import { planTick } from '../../src/engine/supervisor.ts';
import type { Event } from '../../src/schemas/events.ts';
import { answeredRound, checksRoute, doneWith } from '../helpers/answered-round.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import {
  checksFinished,
  checksPending,
  failedCheck,
  firstHead,
  fixPullRequest,
  OPEN,
  openedOnTap,
  passedCheck,
} from '../helpers/open-pull-request.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const recipes = fakeRecipes({
  ale: fakeRecipe({
    steps: ['plan', OPEN],
    actions: { [OPEN]: 'openPullRequest' },
    routes: { [OPEN]: { pull_request: 'plan' } },
    maxRounds: 2,
    pullRequests: [],
  }),
});

const budget = 'test/unit/mash.test.ts used 5.15 s of CPU, over its 5 s budget on the macOS runner';
/** The out doc of a round that committed nothing and judged the failure not this change's. */
const notOurs = doneWith([{ disposition: 'not-this-changes', why: budget }]);

describe('a failing check judged not this change’s (#1177, ADR 0432, amends ADR 0219)', () => {
  let store: EventStore | undefined;
  afterEach(() => store?.close());

  const logOf = (events: readonly Event[]): CommandLog => {
    store = openSqliteEventStore(':memory:');
    const opened = store;
    opened.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });
    return createCommandLog({ store, recipes });
  };
  const tick = (log: CommandLog) =>
    planTick({
      state: log.state(),
      due: [],
      expiredLeases: [],
      progress: { progress: () => undefined },
      recipes,
      now,
    }).commands;
  const batch = (log: CommandLog): Batch => {
    const found = log.state().batches.get('b1');
    assert.ok(found);
    return found;
  };
  const issued = (log: CommandLog, command: ReturnType<typeof tick>[number] | undefined) => {
    assert.ok(command, 'no command to issue');
    const decision = log.issue(command, now);
    assert.equal(decision.kind, 'accepted', JSON.stringify(decision));
    return decision.kind === 'accepted' ? decision.events : [];
  };
  // What a pass records of the checks on the head, as the helpers build them.
  const record = (log: CommandLog, event: Event) => {
    assert.ok(
      event.type === 'pull_request.checks_pending' || event.type === 'pull_request.checks_finished',
    );
    assert.equal(log.issue({ kind: 'record', event }, now).kind, 'accepted');
  };

  /** The batch whose round 2 judged `ci / test` not this change's and committed nothing. */
  const judged = (): CommandLog =>
    logOf([
      ...openedOnTap(),
      checksFinished('b1', firstHead),
      ...answeredRound(checksRoute(), notOurs),
    ]);
  const rerun = {
    kind: 'rerun_checks',
    batchId: 'b1',
    pullRequest: fixPullRequest,
    head: firstHead,
  };

  it('reruns the failed check once, instead of sending the batch back for another round', () => {
    const log = judged();
    assert.deepStrictEqual(tick(log), [rerun]);
    assert.equal(batch(log).lane.kind, 'on_tap');
  });

  /** The batch after its rerun was asked for, once. */
  const rerunAsked = (): CommandLog => {
    const log = judged();
    assert.deepStrictEqual(tick(log), [rerun]);
    issued(log, tick(log)[0]);
    return log;
  };

  it('keeps the batch On tap with nothing more to do once the rerun is asked for', () => {
    const log = rerunAsked();
    assert.equal(batch(log).lane.kind, 'on_tap');
    assert.deepStrictEqual(tick(log), []);
  });

  it('asks for nothing more when the rerun passes', () => {
    const log = rerunAsked();
    record(log, checksPending('b1', firstHead));
    assert.deepStrictEqual(tick(log), []);
    const passing = [{ ...failedCheck, conclusion: 'success' as const }, passedCheck];
    record(log, checksFinished('b1', firstHead, passing));
    assert.deepStrictEqual(tick(log), []);
    assert.equal(batch(log).lane.kind, 'on_tap');
  });

  it('stops the batch when the same check fails again on the same head, though it has rounds left', () => {
    const log = rerunAsked();
    record(log, checksPending('b1', firstHead));
    record(log, checksFinished('b1', firstHead));
    const commands = tick(log);
    assert.equal(commands.length, 1, JSON.stringify(commands));
    const events = issued(log, commands[0]);
    const stuck = events.at(-1);
    assert.equal(stuck?.type, 'batch.stuck');
    assert.equal(batch(log).lane.kind, 'stuck');
    const reason = stuck?.type === 'batch.stuck' ? stuck.reason : undefined;
    assert.equal(reason?.kind, 'pull_request_failed');
    assert.deepStrictEqual(
      reason?.kind === 'pull_request_failed' && reason.failed.map(({ name }) => name),
      [failedCheck.name],
    );
    const status = renderStatus(batch(log));
    assert.match(status, /ci \/ test/);
    assert.match(status, /failed again/);
  });
});
