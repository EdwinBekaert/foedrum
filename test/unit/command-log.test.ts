// The command layer's one way to append: decided against every committed event, in the transaction
// that appends. Two logs on one store stand for two writers, such as a driver
// and a terminal command.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { attemptKey } from '../../src/engine/attempt-key.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { removeTree } from '../../src/platform/remove.ts';
import type { Event } from '../../src/schemas/events.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { fakeRecipe, fakeRecipes } from '../helpers/fake-recipes.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const t0 = new Date('2026-10-15T12:00:00.000Z');
const iso = (minutes: number): string => new Date(t0.getTime() + minutes * 60_000).toISOString();
const recipes = fakeRecipes({ pint: fakeRecipe({ steps: ['plan', 'implement'] }) });

const stuck: Event[] = [
  eventBuilders['batch.ordered']({ routeBy: iso(60) }),
  recipeChosenBy.label({ recipe: 'pint', reason: 'label' }),
  eventBuilders['step.scheduled']({ stepId: 'plan', deadlineAt: iso(60) }),
  eventBuilders['step.started']({ stepId: 'plan' }),
  eventBuilders['batch.stuck']({
    reason: { kind: 'waiting_for_session', stepId: 'plan' },
    options: ['retry', 'skip', 'recipe', 'rewind', 'cancel'],
    remindAt: iso(120),
  }),
];
const retry = { kind: 'retry', batchId: 'b1', by: 'ada', via: 'terminal' } as const;
const key = attemptKey.encode({ batchId: 'b1', stepId: 'plan', attempt: 2 });

describe('createCommandLog', () => {
  let store: EventStore;

  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
    store.withTransaction((tx) => {
      for (const event of stuck) tx.append(event);
    });
  });
  afterEach(() => store.close());

  const log = () => createCommandLog({ store, recipes });
  const types = () => store.eventsAfter(0).map(({ event }) => event.type);

  it('folds again from empty after a forget (ADR 0383)', () => {
    const terminal = log();
    assert.equal(terminal.state().batches.has('b1'), true);
    store.forget(['b1']);
    assert.equal(terminal.state().batches.has('b1'), false);
  });

  it('appends the events of an accepted command, and its state folds them', () => {
    const terminal = log();
    const decision = terminal.issue(retry, t0);
    assert.equal(decision.kind, 'accepted');
    assert.deepStrictEqual(types().slice(stuck.length), ['batch.resumed', 'step.scheduled']);
    assert.equal(terminal.state().batches.get('b1')?.lane.kind, 'brewing');
  });

  it('schedules with the reminder and routing intervals it is given', () => {
    const reminded = createCommandLog({ store, recipes, reminderMs: 60_000 });
    reminded.issue({ kind: 'remind', batchId: 'b1' }, new Date(iso(120)));
    const lane = reminded.state().batches.get('b1')?.lane;
    assert.equal(lane?.kind === 'stuck' && lane.remindAt, iso(121));
    const ordered = createCommandLog({ store, recipes, routingMs: 5 * 60_000 });
    ordered.issue({ kind: 'order', batchId: 'b2', order: { issue: 2 } }, t0);
    assert.deepStrictEqual(
      store.eventsAfter(0).at(-1)?.event,
      eventBuilders['batch.ordered']({
        batchId: 'b2',
        order: { issue: 2 },
        routeBy: iso(5),
        at: t0.toISOString(),
      }),
    );
  });

  it('decides against the events another writer appended since it last read the store', () => {
    const driver = log();
    const terminal = log();
    assert.equal(driver.state().batches.get('b1')?.lane.kind, 'stuck');
    assert.equal(terminal.issue(retry, t0).kind, 'accepted');
    // The driver's last read still shows b1 Stuck; a second retry would schedule plan#2 twice.
    const decision = driver.issue(retry, t0);
    assert.deepStrictEqual(decision, {
      kind: 'refused',
      reason: 'batch b1 is brewing; retry needs it stuck',
    });
    assert.equal(types().length, stuck.length + 2);
    assert.equal(driver.state().batches.get('b1')?.lane.kind, 'brewing');
  });

  it('decides against an event another writer commits just before its transaction starts', () => {
    // The other writer's commit lands after the log last read the store, as the write
    // transaction is about to begin.
    let raced = false;
    const racing: EventStore = {
      ...store,
      withTransaction: (fn) => {
        if (!raced) {
          raced = true;
          store.withTransaction((tx) =>
            tx.append(eventBuilders['batch.cancelled']({ by: 'bob', via: 'comment' })),
          );
        }
        return store.withTransaction(fn);
      },
    };
    const driver = createCommandLog({ store: racing, recipes });
    assert.equal(driver.state().batches.get('b1')?.lane.kind, 'stuck');
    assert.deepStrictEqual(driver.issue(retry, t0), {
      kind: 'refused',
      reason: 'batch b1 is cancelled; retry needs it stuck',
    });
    assert.equal(types().at(-1), 'batch.cancelled');
  });

  describe('the write lock (#1623)', () => {
    /** `inner` with a count of the events read outside and inside a write transaction. */
    const spied = (inner: EventStore) => {
      const reads = { outside: 0, inside: 0 };
      let open = false;
      const spy: EventStore = {
        ...inner,
        eventsAfter: (id) => {
          const found = inner.eventsAfter(id);
          if (open) reads.inside += found.length;
          else reads.outside += found.length;
          return found;
        },
        withTransaction: (fn) => {
          open = true;
          try {
            return inner.withTransaction(fn);
          } finally {
            open = false;
          }
        },
      };
      return { spy, reads, inTransaction: () => open };
    };

    it('folds every stored event before its write transaction begins, on a log that never read the store', () => {
      const { spy, reads } = spied(store);
      const decision = createCommandLog({ store: spy, recipes }).issue(retry, t0);
      assert.equal(decision.kind, 'accepted');
      assert.deepStrictEqual(reads, { outside: stuck.length, inside: 0 });
    });

    it('reads inside its write transaction only the events committed since its fold', () => {
      const { spy, reads } = spied(store);
      let raced = false;
      const racing: EventStore = {
        ...spy,
        withTransaction: (fn) => {
          if (!raced) {
            raced = true;
            // Another writer commits after the fold and before this transaction begins.
            store.withTransaction((tx) =>
              tx.append(eventBuilders['batch.cancelled']({ by: 'bob', via: 'comment' })),
            );
          }
          return spy.withTransaction(fn);
        },
      };
      assert.deepStrictEqual(createCommandLog({ store: racing, recipes }).issue(retry, t0), {
        kind: 'refused',
        reason: 'batch b1 is cancelled; retry needs it stuck',
      });
      assert.deepStrictEqual(reads, { outside: stuck.length, inside: 1 });
    });

    it('makes a command from the transaction reads inside the write transaction: regression test', () => {
      const { spy, inTransaction } = spied(store);
      let ranInside: boolean | undefined;
      const decision = createCommandLog({ store: spy, recipes }).issue((tx) => {
        ranInside = inTransaction() && tx.batchLease('b1') === undefined;
        return retry;
      }, t0);
      assert.equal(ranInside, true);
      assert.equal(decision.kind, 'accepted');
    });
  });

  it('commits the extra writes with the events', () => {
    log().issue(retry, t0, (tx) =>
      tx.putLease({ attemptKey: key, owner: 'cellar', expiresAt: new Date(iso(5)) }),
    );
    assert.deepStrictEqual(
      store.currentLeases(t0).map((lease) => lease.attemptKey),
      [key],
    );
  });

  it('appends nothing and runs no extra writes for a refused command', () => {
    let ran = false;
    const decision = log().issue(
      { kind: 'skip', batchId: 'b9', by: 'ada', via: 'terminal' },
      t0,
      () => {
        ran = true;
      },
    );
    assert.deepStrictEqual(decision, { kind: 'refused', reason: 'batch b9 was never ordered' });
    assert.equal(ran, false);
    assert.equal(types().length, stuck.length);
  });

  it('rolls the events back when the extra writes throw', () => {
    const terminal = log();
    assert.throws(
      () =>
        terminal.issue(retry, t0, () => {
          throw new Error('the disk is full');
        }),
      /the disk is full/,
    );
    assert.equal(types().length, stuck.length);
    assert.equal(terminal.state().batches.get('b1')?.lane.kind, 'stuck');
  });
});

describe('createCommandLog on a store another process forgets in', () => {
  let dir: TempDir;
  /** The connection of the process the log belongs to, and that of the process that runs rack. */
  let serve: EventStore;
  let rack: EventStore;

  beforeEach(() => {
    dir = makeTempDir('command-log');
    const path = join(dir.path, 'index.db');
    serve = openSqliteEventStore(path);
    serve.withTransaction((tx) => {
      for (const event of stuck) tx.append(event);
      tx.append(eventBuilders['batch.ordered']({ batchId: 'b2', order: { issue: 2 } }));
    });
    rack = openSqliteEventStore(path);
  });
  afterEach(() => {
    serve.close();
    rack.close();
    removeTree(dir.path);
  });

  const failing = {
    kind: 'mark_failing',
    batchId: 'b1',
    pass: 'effects',
    summary: 'close.comment failed',
    since: iso(0),
    reading: false,
  } as const;

  it('folds again from empty, so the batch is gone from its state', () => {
    const log = createCommandLog({ store: serve, recipes });
    assert.deepStrictEqual([...log.state().batches.keys()], ['b1', 'b2']);
    rack.forget(['b1']);
    assert.deepStrictEqual([...log.state().batches.keys()], ['b2']);
  });

  it('folds again from empty when it catches up', async () => {
    const log = createCommandLog({ store: serve, recipes });
    await log.catchUp();
    rack.forget(['b1']);
    await log.catchUp();
    assert.deepStrictEqual([...log.state().batches.keys()], ['b2']);
  });

  it('refuses a command on the batch when the forget lands just before its transaction starts', () => {
    let raced = false;
    const racing: EventStore = {
      ...serve,
      withTransaction: (fn) => {
        if (!raced) {
          raced = true;
          rack.forget(['b1']);
        }
        return serve.withTransaction(fn);
      },
    };
    const log = createCommandLog({ store: racing, recipes });
    assert.deepStrictEqual(log.issue(failing, t0), {
      kind: 'refused',
      reason: 'batch b1 was never ordered',
    });
    // A process that starts now can still fold the log.
    const fresh = createCommandLog({ store: rack, recipes });
    assert.deepStrictEqual([...fresh.state().batches.keys()], ['b2']);
  });
});
