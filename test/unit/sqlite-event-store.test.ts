import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type DatabaseSyncOptions, type StatementSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import {
  DuplicateEffectError,
  type EffectKey,
  type EventStore,
  type KeptOutDoc,
  ReplayError,
} from '../../src/engine/event-store.ts';
import {
  EVENT_STORE_VERSION,
  openSqliteEventStore,
  type SqliteEventStoreOptions,
} from '../../src/engine/sqlite-event-store.ts';
import type { Event } from '../../src/schemas/events.ts';
import { z } from '../../src/schemas/zod.ts';
import { eventBuilders, recipeChosenBy } from '../helpers/events.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const routeBy = '2026-12-31T00:00:00.000Z';
const orderedB1 = eventBuilders['batch.ordered']({ batchId: 'b1', order: { issue: 6 }, routeBy });
const orderedB2 = eventBuilders['batch.ordered']({ batchId: 'b2', order: { issue: 6 }, routeBy });
const orderedB3 = eventBuilders['batch.ordered']({ batchId: 'b3', order: { issue: 6 }, routeBy });
const orderedB4 = eventBuilders['batch.ordered']({ batchId: 'b4', order: { issue: 6 }, routeBy });
/** The fields that name attempt `attempt` of `stepId` in `batchId`. */
const attemptOf = (batchId: string, attempt = 1, stepId = 'plan') => ({
  batchId,
  stepId,
  attempt,
});
/** The fields of a stop at plan's deadline, but its batch and reminder. */
const pastDeadline: Pick<Extract<Event, { type: 'batch.stuck' }>, 'at' | 'reason' | 'options'> = {
  at: '2026-10-15T12:00:00.000Z',
  reason: { kind: 'deadline_passed', stepId: 'plan', deadlineAt: '2026-10-15T11:00:00Z' },
  options: ['retry'],
};
const onSibling = { kind: 'sibling', batchId: 'other' } as const;
const keptDoc = (more: Partial<KeptOutDoc> = {}): KeptOutDoc => ({
  batchId: 'b1',
  stepId: 'plan',
  attempt: 1,
  text: '# Plan\n',
  ...more,
});
const key: EffectKey = { batchId: 'b1', stepId: 'open-pr', attempt: 1, effect: 'pull_request' };
// The key of the event recordEffect appends for `key`: the event log is the idempotency ledger.
const appliedKey = '["b1","open-pr",1,"pull_request"]';
const lease = {
  attemptKey: '["b1","plan",1]',
  owner: 'cellar',
  expiresAt: new Date('2026-10-15T10:01:00Z'),
};
const at = (iso: string): Date => new Date(iso);

// Every store a test opens, closed afterwards so its files can be removed (Windows keeps them open).
const opened: (EventStore | DatabaseSync)[] = [];
const open = (path: string, options?: SqliteEventStoreOptions): EventStore => {
  const store = openSqliteEventStore(path, options);
  opened.push(store);
  return store;
};
const raw = (path: string): DatabaseSync => {
  const db = new DatabaseSync(path);
  opened.push(db);
  return db;
};
const closeAll = () => {
  for (const handle of opened.splice(0)) {
    try {
      handle.close();
    } catch {
      // already closed by the test
    }
  }
};

describe('SqliteEventStore in memory', () => {
  let store: EventStore;
  beforeEach(() => {
    store = open(':memory:');
  });
  afterEach(closeAll);

  describe('append and eventsAfter', () => {
    it('returns committed events after an id, oldest first, with growing ids', () => {
      const ids = store.withTransaction((tx) => [
        tx.append(orderedB1),
        tx.append(orderedB2),
        tx.append(orderedB3),
      ]);
      assert.equal(ids.length, 3);
      assert.ok((ids[0] as number) < (ids[1] as number) && (ids[1] as number) < (ids[2] as number));

      assert.deepEqual(store.eventsAfter(0), [
        { id: ids[0], event: orderedB1 },
        { id: ids[1], event: orderedB2 },
        { id: ids[2], event: orderedB3 },
      ]);
      assert.deepEqual(
        store.eventsAfter(ids[0] as number).map((stored) => stored.id),
        [ids[1], ids[2]],
      );
      assert.deepEqual(store.eventsAfter(ids[2] as number), []);
    });

    it('returns at most limit events', () => {
      store.withTransaction((tx) => {
        for (const event of [orderedB1, orderedB2, orderedB3]) tx.append(event);
      });
      assert.deepEqual(
        store.eventsAfter(0, 2).map((stored) => stored.event),
        [orderedB1, orderedB2],
      );
    });

    it('rejects an event that fails the schema and keeps nothing of the transaction', () => {
      const invalid = eventBuilders['batch.ordered']({
        batchId: 'b2',
        order: { issue: -1 },
        routeBy,
      });
      assert.throws(
        () =>
          store.withTransaction((tx) => {
            tx.append(orderedB1);
            tx.append(invalid);
          }),
        { name: 'ZodError' },
      );
      assert.deepEqual(store.eventsAfter(0), []);
    });
  });

  describe('withTransaction', () => {
    it('commits an append, a lease and an effect together', () => {
      const result = store.withTransaction((tx) => {
        tx.append(orderedB1);
        tx.putLease(lease);
        tx.recordEffect(key, { pullRequest: 'https://github.com/o/r/pull/1' });
        return 'done';
      });

      assert.equal(result, 'done');
      assert.deepEqual(
        store.eventsAfter(0).map((stored) => stored.event),
        [
          orderedB1,
          eventBuilders['effect.applied']({
            key: appliedKey,
            result: { pullRequest: 'https://github.com/o/r/pull/1' },
          }),
        ],
      );
      assert.deepEqual(store.currentLeases(at('2026-10-15T10:00:00Z')), [lease]);
      assert.deepEqual(store.findEffect(key), {
        result: { pullRequest: 'https://github.com/o/r/pull/1' },
      });
    });

    it('rolls back the append, the lease and the effect when the callback throws', () => {
      const failure = new Error('crash after the writes');
      assert.throws(
        () =>
          store.withTransaction((tx) => {
            tx.append(orderedB1);
            tx.putLease(lease);
            tx.recordEffect(key, 'result');
            throw failure;
          }),
        (error) => error === failure,
      );

      assert.deepEqual(store.eventsAfter(0), []);
      assert.deepEqual(store.currentLeases(at('2026-10-15T10:00:00Z')), []);
      assert.equal(store.findEffect(key), undefined);
    });

    it('records an effect of a batch once, and names the batch when it comes again', () => {
      const batchKey: EffectKey = { batchId: 'b1', effect: 'claim.label' };
      store.withTransaction((tx) => tx.recordEffect(batchKey, 'first'));
      assert.throws(
        () => store.withTransaction((tx) => tx.recordEffect(batchKey, 'second')),
        (error) =>
          error instanceof DuplicateEffectError &&
          error.message === 'Effect claim.label of b1 was already applied',
      );
      assert.deepEqual(store.findEffect(batchKey), { result: 'first' });
    });

    it('rejects a duplicate effect and undoes the other writes of its transaction', () => {
      store.withTransaction((tx) => tx.recordEffect(key, 'first'));

      assert.throws(
        () =>
          store.withTransaction((tx) => {
            tx.append(orderedB1);
            tx.putLease(lease);
            tx.recordEffect(key, 'second');
          }),
        (error) => error instanceof DuplicateEffectError && error.key === key,
      );

      assert.deepEqual(
        store.eventsAfter(0).map((stored) => stored.event),
        [eventBuilders['effect.applied']({ key: appliedKey, result: 'first' })],
      );
      assert.deepEqual(store.currentLeases(at('2026-10-15T10:00:00Z')), []);
      assert.deepEqual(store.findEffect(key), { result: 'first' });
    });

    it('treats effects that differ in any part of the key as different effects', () => {
      const others: EffectKey[] = [
        { ...key, batchId: 'b2' },
        { ...key, stepId: 'other' },
        { ...key, attempt: 2 },
        { ...key, effect: 'comment' },
      ];
      store.withTransaction((tx) => {
        tx.recordEffect(key, 0);
        others.forEach((other, i) => {
          tx.recordEffect(other, i + 1);
        });
      });
      assert.deepEqual(
        [key, ...others].map((k) => store.findEffect(k)),
        [0, 1, 2, 3, 4].map((result) => ({ result })),
      );
    });

    it('indexes an appended effect.applied event like a recorded effect', () => {
      store.withTransaction((tx) =>
        tx.append(eventBuilders['effect.applied']({ key: appliedKey, result: 'appended' })),
      );
      assert.deepEqual(store.findEffect(key), { result: 'appended' });
      assert.throws(
        () => store.withTransaction((tx) => tx.recordEffect(key, 'again')),
        (error) => error instanceof DuplicateEffectError && error.key === key,
      );
      assert.throws(
        () =>
          store.withTransaction((tx) =>
            tx.append(eventBuilders['effect.applied']({ key: appliedKey, result: 'again' })),
          ),
        (error) => error instanceof DuplicateEffectError && isDeepStrictEqual(error.key, key),
      );
      assert.equal(store.eventsAfter(0).length, 1);
    });

    it('writes nothing for a rejected duplicate effect, even when the caller catches it', () => {
      const tolerate = (write: () => void) => {
        try {
          write();
        } catch (error) {
          if (!(error instanceof DuplicateEffectError)) throw error;
        }
      };
      store.withTransaction((tx) => tx.recordEffect(key, 'first'));
      store.withTransaction((tx) => {
        tolerate(() => tx.recordEffect(key, 'second'));
        tolerate(() =>
          tx.append(eventBuilders['effect.applied']({ key: appliedKey, result: 'third' })),
        );
        tx.append(orderedB1);
      });

      assert.deepEqual(
        store.eventsAfter(0).map((stored) => stored.event),
        [eventBuilders['effect.applied']({ key: appliedKey, result: 'first' }), orderedB1],
      );
      assert.deepEqual(store.findEffect(key), { result: 'first' });
    });

    it('rejects an effect.applied event whose key is not a canonical effect key', () => {
      for (const text of ['open-pr', '["b1", "open-pr", 1, "pull_request"]']) {
        assert.throws(
          () =>
            store.withTransaction((tx) =>
              tx.append(eventBuilders['effect.applied']({ key: text, result: 1 })),
            ),
          /Must be a canonical effect key/,
        );
      }
      assert.deepEqual(store.eventsAfter(0), []);
    });

    it('records an effect without a result as null', () => {
      store.withTransaction((tx) => tx.recordEffect(key, undefined));
      assert.deepEqual(store.findEffect(key), { result: null });
    });

    it('rejects a nested transaction and rolls back the outer one', () => {
      assert.throws(
        () =>
          store.withTransaction((tx) => {
            tx.append(orderedB1);
            store.withTransaction((inner) => inner.append(orderedB2));
          }),
        /cannot be nested/,
      );
      assert.deepEqual(store.eventsAfter(0), []);
    });

    it('rejects an asynchronous callback and rolls back what it wrote', () => {
      assert.throws(
        () =>
          store.withTransaction(async (tx) => {
            tx.append(orderedB1);
          }),
        /must be synchronous/,
      );
      assert.deepEqual(store.eventsAfter(0), []);
    });

    it('refuses writes through a transaction that has ended', () => {
      let kept: Parameters<Parameters<EventStore['withTransaction']>[0]>[0] | undefined;
      store.withTransaction((tx) => {
        kept = tx;
      });
      assert.throws(() => kept?.append(orderedB1), /transaction has ended/);
      assert.throws(() => kept?.putLease(lease), /transaction has ended/);
      assert.throws(() => kept?.releaseLease(lease.attemptKey), /transaction has ended/);
      assert.throws(() => kept?.recordEffect(key, 1), /transaction has ended/);
      assert.deepEqual(store.eventsAfter(0), []);
    });

    it('leaves no unhandled rejection behind when it rejects an asynchronous callback', async () => {
      const rejections: unknown[] = [];
      const onRejection = (reason: unknown) => rejections.push(reason);
      process.on('unhandledRejection', onRejection);
      try {
        assert.throws(
          () =>
            store.withTransaction(async (tx) => {
              await null;
              tx.append(orderedB1);
            }),
          /must be synchronous/,
        );
        await new Promise((resolve) => setImmediate(resolve));
      } finally {
        process.off('unhandledRejection', onRejection);
      }
      assert.deepEqual(rejections, []);
      assert.deepEqual(store.eventsAfter(0), []);
    });

    it('accepts a new transaction after a rollback', () => {
      const failure = new Error('first fails');
      assert.throws(
        () =>
          store.withTransaction(() => {
            throw failure;
          }),
        (error) => error === failure,
      );
      store.withTransaction((tx) => tx.append(orderedB1));
      assert.equal(store.eventsAfter(0).length, 1);
    });
  });

  describe('leases', () => {
    it('lists only leases still alive at now', () => {
      const other = {
        attemptKey: '["b2","plan",1]',
        owner: 'session',
        expiresAt: at('2026-10-15T10:02:00Z'),
      };
      store.withTransaction((tx) => {
        tx.putLease(lease);
        tx.putLease(other);
      });

      assert.deepEqual(store.currentLeases(at('2026-10-15T10:00:00Z')), [lease, other]);
      assert.deepEqual(store.currentLeases(at('2026-10-15T10:01:00Z')), [other]);
      assert.deepEqual(store.currentLeases(at('2026-10-15T10:02:00Z')), []);
    });

    it('lists the leases that expired at or before now, earliest first', () => {
      const later = {
        attemptKey: '["b2","plan",1]',
        owner: 'session',
        expiresAt: at('2026-10-15T10:02:00Z'),
      };
      store.withTransaction((tx) => {
        tx.putLease(later);
        tx.putLease(lease);
      });

      assert.deepEqual(store.expiredLeases(at('2026-10-15T10:00:00Z')), []);
      assert.deepEqual(store.expiredLeases(at('2026-10-15T10:01:00Z')), [lease]);
      assert.deepEqual(store.expiredLeases(at('2026-10-15T10:05:00Z')), [lease, later]);
    });

    it('no longer lists an expired lease once it is released', () => {
      store.withTransaction((tx) => tx.putLease(lease));
      store.withTransaction((tx) => tx.releaseLease(lease.attemptKey));
      assert.deepEqual(store.expiredLeases(at('2026-10-15T10:05:00Z')), []);
    });

    it('refuses an invalid now for expired leases', () => {
      assert.throws(() => store.expiredLeases(new Date(Number.NaN)), /now must be a valid date/);
    });

    it('renews a lease in place and releases it', () => {
      const renewed = { ...lease, expiresAt: at('2026-10-15T10:05:00Z') };
      store.withTransaction((tx) => tx.putLease(lease));
      store.withTransaction((tx) => tx.putLease(renewed));
      assert.deepEqual(store.currentLeases(at('2026-10-15T10:03:00Z')), [renewed]);

      store.withTransaction((tx) => tx.releaseLease(lease.attemptKey));
      assert.deepEqual(store.currentLeases(at('2026-10-15T10:00:00Z')), []);
    });

    for (const field of ['owner', 'attemptKey'] as const) {
      it(`rejects a lease with an empty ${field} and stores nothing`, () => {
        assert.throws(
          () => store.withTransaction((tx) => tx.putLease({ ...lease, [field]: '' })),
          new RegExp(field),
        );
        assert.deepEqual(store.currentLeases(at('2026-10-15T10:00:00Z')), []);
      });
    }

    it('refuses a lease whose attempt key is not canonical and stores nothing', () => {
      assert.throws(
        () => store.withTransaction((tx) => tx.putLease({ ...lease, attemptKey: 'b1/plan#1' })),
        /Must be a canonical attempt key/,
      );
      assert.deepEqual(store.currentLeases(at('2026-10-15T10:00:00Z')), []);
    });

    it('rejects a lease with an invalid expiry', () => {
      assert.throws(
        () => store.withTransaction((tx) => tx.putLease({ ...lease, expiresAt: new Date('x') })),
        /expiresAt/,
      );
    });
  });

  describe('batch leases', () => {
    const held = { batchId: 'b1', owner: 'cellar', expiresAt: at('2026-10-15T10:01:00Z') };
    const other = { batchId: 'b2', owner: 'session-7', expiresAt: at('2026-10-15T10:02:00Z') };

    it('lists only batch leases still alive at now, by batch id', () => {
      store.withTransaction((tx) => {
        tx.putBatchLease(other);
        tx.putBatchLease(held);
      });
      assert.deepEqual(store.batchLeases(at('2026-10-15T10:00:00Z')), [held, other]);
      assert.deepEqual(store.batchLeases(at('2026-10-15T10:01:00Z')), [other]);
      assert.deepEqual(store.batchLeases(at('2026-10-15T10:02:00Z')), []);
    });

    it('reads a batch lease in a transaction, alive or expired', () => {
      store.withTransaction((tx) => tx.putBatchLease(held));
      assert.deepEqual(
        store.withTransaction((tx) => [tx.batchLease('b1'), tx.batchLease('b2')]),
        [held, undefined],
      );
    });

    it('replaces a batch lease in place and releases it', () => {
      const taken = { ...held, owner: 'session-7', expiresAt: at('2026-10-15T10:05:00Z') };
      store.withTransaction((tx) => tx.putBatchLease(held));
      store.withTransaction((tx) => tx.putBatchLease(taken));
      assert.deepEqual(store.batchLeases(at('2026-10-15T10:03:00Z')), [taken]);
      store.withTransaction((tx) => tx.releaseBatchLease('b1'));
      assert.deepEqual(store.batchLeases(at('2026-10-15T10:00:00Z')), []);
    });

    it('keeps batch leases apart from attempt leases', () => {
      store.withTransaction((tx) => {
        tx.putBatchLease(held);
        tx.putLease(lease);
      });
      store.withTransaction((tx) => tx.releaseLease(lease.attemptKey));
      assert.deepEqual(store.batchLeases(at('2026-10-15T10:00:00Z')), [held]);
      assert.deepEqual(store.currentLeases(at('2026-10-15T10:00:00Z')), []);
    });

    it('rolls a batch lease back with its transaction', () => {
      assert.throws(() =>
        store.withTransaction((tx) => {
          tx.putBatchLease(held);
          throw new Error('crash');
        }),
      );
      assert.deepEqual(store.batchLeases(at('2026-10-15T10:00:00Z')), []);
    });

    for (const [field, value] of [
      ['batchId', 'B 1'],
      ['owner', ''],
    ] as const) {
      it(`rejects a batch lease with an invalid ${field} and stores nothing`, () => {
        assert.throws(
          () => store.withTransaction((tx) => tx.putBatchLease({ ...held, [field]: value })),
          new RegExp(field),
        );
        assert.deepEqual(store.batchLeases(at('2026-10-15T10:00:00Z')), []);
      });
    }

    it('rejects a batch lease with an invalid expiry, and an invalid now', () => {
      assert.throws(
        () =>
          store.withTransaction((tx) => tx.putBatchLease({ ...held, expiresAt: new Date('x') })),
        /expiresAt/,
      );
      assert.throws(() => store.batchLeases(new Date(Number.NaN)), /now must be a valid date/);
    });
  });

  describe("a serve's heartbeat (#1376)", () => {
    it('has no time before a serve recorded one', () => {
      assert.equal(store.serveSeen(), undefined);
    });

    it('gives back the time a serve recorded', () => {
      store.withTransaction((tx) => tx.putServeSeen(at('2026-12-03T15:28:41.123Z')));
      assert.deepEqual(store.serveSeen(), at('2026-12-03T15:28:41.123Z'));
    });

    it('keeps only the last time recorded', () => {
      store.withTransaction((tx) => tx.putServeSeen(at('2026-12-03T15:28:41Z')));
      store.withTransaction((tx) => tx.putServeSeen(at('2026-12-03T15:29:46Z')));
      assert.deepEqual(store.serveSeen(), at('2026-12-03T15:29:46Z'));
    });

    it('rolls a heartbeat back with its transaction', () => {
      assert.throws(() =>
        store.withTransaction((tx) => {
          tx.putServeSeen(at('2026-12-03T15:28:41Z'));
          throw new Error('crash');
        }),
      );
      assert.equal(store.serveSeen(), undefined);
    });

    it('rejects a time that is not a date and keeps the one before', () => {
      store.withTransaction((tx) => tx.putServeSeen(at('2026-12-03T15:28:41Z')));
      assert.throws(
        () => store.withTransaction((tx) => tx.putServeSeen(new Date('x'))),
        /valid date/,
      );
      assert.deepEqual(store.serveSeen(), at('2026-12-03T15:28:41Z'));
    });

    it('is no event, lease or effect: the log and the leases stay as they were', () => {
      store.withTransaction((tx) => tx.putServeSeen(at('2026-12-03T15:28:41Z')));
      assert.equal(store.lastEventId(), 0);
      assert.deepEqual(store.currentLeases(at('2026-12-03T15:28:41Z')), []);
      assert.deepEqual(store.batchLeases(at('2026-12-03T15:28:41Z')), []);
    });
  });

  describe("a serve's last slow loop (#1566)", () => {
    const slow = {
      at: at('2026-12-06T15:26:40.123Z'),
      ms: 61_000,
      slowest: [
        { part: 'tick' as const, ms: 61_000 },
        { part: 'drive' as const, batchId: '12-1', ms: 60_000 },
        { part: 'intake poll' as const, ms: 2_000 },
      ],
    };

    it('has no loop before a serve recorded one', () => {
      assert.equal(store.slowLoop(), undefined);
    });

    it('gives back the loop a serve recorded, with its time, length and slowest parts', () => {
      store.withTransaction((tx) => tx.putSlowLoop(slow));
      assert.deepEqual(store.slowLoop(), slow);
    });

    it('keeps only the last loop recorded', () => {
      const later = {
        at: at('2026-12-06T16:02:00Z'),
        ms: 75_000,
        slowest: [{ part: 'rack poll' as const, ms: 75_000 }],
      };
      store.withTransaction((tx) => tx.putSlowLoop(slow));
      store.withTransaction((tx) => tx.putSlowLoop(later));
      assert.deepEqual(store.slowLoop(), later);
    });

    it('keeps a part timed below zero, as when the wall clock stepped back, as 0 ms', () => {
      const stepped = { ...slow, slowest: [{ part: 'rack poll' as const, ms: -1_500 }] };
      store.withTransaction((tx) => tx.putSlowLoop(stepped));
      assert.deepEqual(store.slowLoop()?.slowest, [{ part: 'rack poll', ms: 0 }]);
    });

    describe('the parts of a tick (#1661)', () => {
      const parts = [
        { part: 'state branch flush' as const, ms: 61_000 },
        { part: 'effects' as const, batchId: '12-1', ms: 40_000 },
        { part: 'drive ends' as const, ms: 30_000 },
        { part: 'cleanup' as const, batchId: '13-1', ms: 20_000 },
      ];

      for (const part of parts) {
        it(`gives back a loop whose slowest part is ${part.part}${part.batchId === undefined ? '' : ' with its batch'}`, () => {
          const loop = { ...slow, slowest: [part] };
          store.withTransaction((tx) => tx.putSlowLoop(loop));
          assert.deepEqual(store.slowLoop(), loop);
        });
      }
    });

    it('rolls a loop back with its transaction', () => {
      assert.throws(
        () =>
          store.withTransaction((tx) => {
            tx.putSlowLoop(slow);
            throw new Error('crash');
          }),
        /crash/,
      );
      assert.equal(store.slowLoop(), undefined);
    });

    it('rejects a time that is not a date and keeps the loop before', () => {
      store.withTransaction((tx) => tx.putSlowLoop(slow));
      assert.throws(
        () => store.withTransaction((tx) => tx.putSlowLoop({ ...slow, at: new Date('x') })),
        /valid date/,
      );
      assert.deepEqual(store.slowLoop(), slow);
    });

    it('is no event, lease or effect, and leaves the heartbeat alone', () => {
      store.withTransaction((tx) => tx.putServeSeen(at('2026-12-06T15:26:00Z')));
      store.withTransaction((tx) => tx.putSlowLoop(slow));
      assert.equal(store.lastEventId(), 0);
      assert.deepEqual(store.currentLeases(slow.at), []);
      assert.deepEqual(store.batchLeases(slow.at), []);
      assert.deepEqual(store.serveSeen(), at('2026-12-06T15:26:00Z'));
    });
  });

  describe('batchesPastDeadline', () => {
    const now = at('2026-10-15T12:00:00Z');

    it('lists batches whose scheduled deadline is at or before now, earliest first', () => {
      store.withTransaction((tx) => {
        tx.append(
          eventBuilders['batch.ordered']({ batchId: 'late', order: { issue: 6 }, routeBy }),
        );
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('late'),
            deadlineAt: '2026-10-15T11:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('due-now'),
            deadlineAt: '2026-10-15T12:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('earliest'),
            deadlineAt: '2026-10-15T09:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('future'),
            deadlineAt: '2026-10-15T12:00:01Z',
          }),
        );
      });
      assert.deepEqual(store.batchesPastDeadline(now), [
        { batchId: 'earliest', deadlineAt: at('2026-10-15T09:00:00Z') },
        { batchId: 'late', deadlineAt: at('2026-10-15T11:00:00Z') },
        { batchId: 'due-now', deadlineAt: now },
      ]);
    });

    it('compares deadlines as times, whatever their precision', () => {
      store.withTransaction((tx) => {
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('fraction'),
            deadlineAt: '2026-10-15T12:00:00.5Z',
          }),
        );
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('whole'),
            deadlineAt: '2026-10-15T11:59:59Z',
          }),
        );
      });
      assert.deepEqual(store.batchesPastDeadline(now), [
        { batchId: 'whole', deadlineAt: at('2026-10-15T11:59:59Z') },
      ]);
    });

    it('uses the latest deadline of a batch and keeps it while the step runs', () => {
      store.withTransaction((tx) => {
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('b1'),
            deadlineAt: '2026-10-15T11:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('b1', 2),
            deadlineAt: '2026-10-15T13:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('b2'),
            deadlineAt: '2026-10-15T11:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['step.started']({ ...attemptOf('b2'), at: '2026-10-15T12:00:00.000Z' }),
        );
      });
      assert.deepEqual(store.batchesPastDeadline(now), [
        { batchId: 'b2', deadlineAt: at('2026-10-15T11:00:00Z') },
      ]);
    });

    it('takes the reminder of a Conditioning batch as its deadline', () => {
      store.withTransaction((tx) => {
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('b1'),
            deadlineAt: '2026-10-15T13:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['batch.waiting']({
            batchId: 'b1',
            on: { kind: 'sibling', batchId: 'b2' },
            remindAt: '2026-10-15T11:30:00Z',
          }),
        );
      });
      assert.deepEqual(store.batchesPastDeadline(now), [
        { batchId: 'b1', deadlineAt: at('2026-10-15T11:30:00Z') },
      ]);
    });

    const settling: [string, Event][] = [
      [
        'step.finished',
        eventBuilders['step.finished']({
          ...attemptOf('b1'),
          at: '2026-10-15T12:05:00.000Z',
          outcome: { kind: 'cancelled' },
        }),
      ],
      [
        'batch.stuck',
        eventBuilders['batch.stuck']({
          ...pastDeadline,
          batchId: 'b1',
          remindAt: '2026-10-17T11:00:00Z',
        }),
      ],
      [
        'batch.on_tap',
        eventBuilders['batch.on_tap']({
          batchId: 'b1',
          pullRequests: ['https://github.com/o/r/pull/1'],
        }),
      ],
      [
        'batch.cancelled',
        eventBuilders['batch.cancelled']({
          at: '2026-10-15T12:00:00.000Z',
          batchId: 'b1',
          by: 'octocat',
          via: 'plugin',
        }),
      ],
    ];
    for (const [type, event] of settling) {
      it(`clears the deadline of a batch on ${type}`, () => {
        store.withTransaction((tx) => {
          tx.append(
            eventBuilders['step.scheduled']({
              ...attemptOf('b1'),
              deadlineAt: '2026-10-15T11:00:00Z',
            }),
          );
          tx.append(
            eventBuilders['step.scheduled']({
              ...attemptOf('b2'),
              deadlineAt: '2026-10-15T11:00:00Z',
            }),
          );
          tx.append(event);
        });
        assert.deepEqual(
          store.batchesPastDeadline(now).map((due) => due.batchId),
          ['b2'],
        );
      });
    }

    const leavingAlone: [string, Event][] = [
      ['batch.ordered', orderedB1],
      ['batch.recipe_chosen', recipeChosenBy.label({ batchId: 'b1', recipe: 'r', reason: 'x' })],
      [
        'step.started',
        eventBuilders['step.started']({ ...attemptOf('b1'), at: '2026-10-15T12:00:00.000Z' }),
      ],
      [
        'step.skipped',
        eventBuilders['step.skipped']({ batchId: 'b1', stepId: 'gauge', when: 'recipe.testFirst' }),
      ],
      [
        'input.received',
        eventBuilders['input.received']({
          batchId: 'b1',
          stepId: 'plan',
          by: 'octocat',
          via: 'comment',
          answers: [{ q: 'q', answer: 'a' }],
        }),
      ],
      [
        'batch.resumed',
        eventBuilders['batch.resumed']({
          batchId: 'b1',
          by: 'octocat',
          via: 'terminal',
          action: 'retry',
        }),
      ],
      [
        'order.decomposed',
        eventBuilders['order.decomposed']({
          batchId: 'b1',
          subOrders: [{ issue: 7, repo: 'o/r' }],
          dependencies: [],
        }),
      ],
      [
        'batch.rewound',
        eventBuilders['batch.rewound']({
          batchId: 'b1',
          toStepId: 'plan',
          by: 'octocat',
          via: 'plugin',
          shas: {},
        }),
      ],
      [
        'bottle.opened',
        eventBuilders['bottle.opened']({
          bottleId: 'b1',
          repo: 'o/r',
          subOrders: [7],
          pullRequest: 'https://github.com/o/r/pull/1',
        }),
      ],
      [
        'release.observed',
        eventBuilders['release.observed']({ repo: 'o/r', package: 'b1', version: '1.0.0' }),
      ],
      ['effect.applied', eventBuilders['effect.applied']({ key: appliedKey, result: 'r' })],
    ];
    for (const [type, event] of leavingAlone) {
      it(`keeps the deadline of a batch on ${type}`, () => {
        store.withTransaction((tx) => {
          tx.append(
            eventBuilders['step.scheduled']({
              ...attemptOf('b1'),
              deadlineAt: '2026-10-15T11:00:00Z',
            }),
          );
          tx.append(event);
        });
        assert.deepEqual(store.batchesPastDeadline(now), [
          { batchId: 'b1', deadlineAt: at('2026-10-15T11:00:00Z') },
        ]);
      });
    }

    it('keeps the deadline of each step of a batch until that step finishes', () => {
      store.withTransaction((tx) => {
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('b1', 1, 'correctness'),
            deadlineAt: '2026-10-15T11:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('b1', 1, 'security'),
            deadlineAt: '2026-10-15T11:30:00Z',
          }),
        );
        tx.append(
          eventBuilders['step.finished']({
            ...attemptOf('b1', 1, 'correctness'),
            at: '2026-10-15T12:00:00.000Z',
            outcome: { kind: 'cancelled' },
          }),
        );
      });
      assert.deepEqual(store.batchesPastDeadline(now), [
        { batchId: 'b1', deadlineAt: at('2026-10-15T11:30:00Z') },
      ]);
    });

    it('reports the earliest pending deadline of a batch once', () => {
      store.withTransaction((tx) => {
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('b1', 1, 'correctness'),
            deadlineAt: '2026-10-15T11:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('b1', 1, 'security'),
            deadlineAt: '2026-10-15T11:30:00Z',
          }),
        );
      });
      assert.deepEqual(store.batchesPastDeadline(now), [
        { batchId: 'b1', deadlineAt: at('2026-10-15T11:00:00Z') },
      ]);
    });

    it('keeps the deadline of a new attempt when an earlier attempt finishes late', () => {
      store.withTransaction((tx) => {
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('b1', 1),
            deadlineAt: '2026-10-15T11:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('b1', 2),
            deadlineAt: '2026-10-15T11:30:00Z',
          }),
        );
        tx.append(
          eventBuilders['step.finished']({
            ...attemptOf('b1', 1, 'plan'),
            at: '2026-10-15T12:00:00.000Z',
            outcome: { kind: 'cancelled' },
          }),
        );
      });
      assert.deepEqual(store.batchesPastDeadline(now), [
        { batchId: 'b1', deadlineAt: at('2026-10-15T11:30:00Z') },
      ]);
    });

    it('clears the deadlines of every step of a batch when it gets stuck', () => {
      store.withTransaction((tx) => {
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('b1', 1, 'correctness'),
            deadlineAt: '2026-10-15T11:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('b1', 1, 'security'),
            deadlineAt: '2026-10-15T11:30:00Z',
          }),
        );
        tx.append(
          eventBuilders['batch.waiting']({
            batchId: 'b1',
            on: onSibling,
            remindAt: '2026-10-15T11:45:00Z',
          }),
        );
        tx.append(
          eventBuilders['batch.stuck']({
            ...pastDeadline,
            batchId: 'b1',
            remindAt: '2026-10-17T11:00:00Z',
          }),
        );
      });
      assert.deepEqual(store.batchesPastDeadline(now), []);
    });

    it('takes the reminder of a Stuck batch as its deadline (ADR 0025)', () => {
      store.withTransaction((tx) => {
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('b1'),
            deadlineAt: '2026-10-15T11:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['batch.stuck']({
            ...pastDeadline,
            batchId: 'b1',
            remindAt: '2026-10-15T11:30:00Z',
          }),
        );
      });
      assert.deepEqual(store.batchesPastDeadline(now), [
        { batchId: 'b1', deadlineAt: at('2026-10-15T11:30:00Z') },
      ]);
    });

    it('takes the routing deadline of an Ordered batch as its deadline (ADR 0032)', () => {
      store.withTransaction((tx) =>
        tx.append(
          eventBuilders['batch.ordered']({
            batchId: 'b1',
            order: { issue: 6 },
            routeBy: '2026-10-15T11:30:00Z',
          }),
        ),
      );
      assert.deepEqual(store.batchesPastDeadline(now), [
        { batchId: 'b1', deadlineAt: at('2026-10-15T11:30:00Z') },
      ]);
    });

    it('ends the routing deadline when a step is scheduled', () => {
      store.withTransaction((tx) =>
        tx.append(
          eventBuilders['batch.ordered']({
            batchId: 'b1',
            order: { issue: 6 },
            routeBy: '2026-10-15T11:00:00Z',
          }),
        ),
      );
      assert.deepEqual(store.batchesPastDeadline(now), [
        { batchId: 'b1', deadlineAt: at('2026-10-15T11:00:00Z') },
      ]);
      store.withTransaction((tx) =>
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('b1'),
            deadlineAt: '2026-10-15T13:00:00Z',
          }),
        ),
      );
      assert.deepEqual(store.batchesPastDeadline(now), []);
    });

    it('replaces the routing deadline with a Conditioning reminder', () => {
      store.withTransaction((tx) =>
        tx.append(
          eventBuilders['batch.ordered']({
            batchId: 'b1',
            order: { issue: 6 },
            routeBy: '2026-10-15T11:00:00Z',
          }),
        ),
      );
      assert.deepEqual(store.batchesPastDeadline(now), [
        { batchId: 'b1', deadlineAt: at('2026-10-15T11:00:00Z') },
      ]);
      store.withTransaction((tx) =>
        tx.append(
          eventBuilders['batch.waiting']({
            batchId: 'b1',
            on: onSibling,
            remindAt: '2026-10-15T13:00:00Z',
          }),
        ),
      );
      assert.deepEqual(store.batchesPastDeadline(now), []);
    });

    it('replaces the Stuck reminder with the routing deadline of a retry back to Ordered', () => {
      store.withTransaction((tx) => {
        tx.append(
          eventBuilders['batch.stuck']({
            ...pastDeadline,
            batchId: 'b1',
            remindAt: '2026-10-15T11:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['batch.resumed']({
            batchId: 'b1',
            by: 'octocat',
            via: 'plugin',
            action: 'retry',
            routeBy: '2026-10-15T13:00:00Z',
          }),
        );
      });
      // The reminder was due; a leftover row would still show.
      assert.deepEqual(store.batchesPastDeadline(now), []);
      assert.deepEqual(store.batchesPastDeadline(at('2026-10-15T14:00:00Z')), [
        { batchId: 'b1', deadlineAt: at('2026-10-15T13:00:00Z') },
      ]);
    });

    it('ends the Stuck reminder when a step is scheduled', () => {
      store.withTransaction((tx) => {
        tx.append(
          eventBuilders['batch.stuck']({
            ...pastDeadline,
            batchId: 'b1',
            remindAt: '2026-10-15T11:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('b1', 2),
            deadlineAt: '2026-10-15T13:00:00Z',
          }),
        );
      });
      assert.deepEqual(store.batchesPastDeadline(now), []);
    });

    it('replaces the Stuck reminder of a batch', () => {
      store.withTransaction((tx) => {
        tx.append(
          eventBuilders['batch.stuck']({
            ...pastDeadline,
            batchId: 'b1',
            remindAt: '2026-10-15T11:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['batch.stuck']({
            ...pastDeadline,
            batchId: 'b1',
            remindAt: '2026-10-15T13:00:00Z',
          }),
        );
      });
      assert.deepEqual(store.batchesPastDeadline(now), []);
      assert.deepEqual(store.batchesPastDeadline(at('2026-10-15T14:00:00Z')), [
        { batchId: 'b1', deadlineAt: at('2026-10-15T13:00:00Z') },
      ]);
    });

    it('ends the Conditioning reminder when a step is scheduled', () => {
      store.withTransaction((tx) => {
        tx.append(
          eventBuilders['batch.waiting']({
            batchId: 'b1',
            on: onSibling,
            remindAt: '2026-10-15T11:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['step.scheduled']({
            ...attemptOf('b1'),
            deadlineAt: '2026-10-15T13:00:00Z',
          }),
        );
      });
      assert.deepEqual(store.batchesPastDeadline(now), []);
    });

    it('replaces the Conditioning reminder of a batch', () => {
      store.withTransaction((tx) => {
        tx.append(
          eventBuilders['batch.waiting']({
            batchId: 'b1',
            on: onSibling,
            remindAt: '2026-10-15T11:00:00Z',
          }),
        );
        tx.append(
          eventBuilders['batch.waiting']({
            batchId: 'b1',
            on: onSibling,
            remindAt: '2026-10-15T13:00:00Z',
          }),
        );
      });
      assert.deepEqual(store.batchesPastDeadline(now), []);
    });

    it('sets no deadline for a rolled-back schedule', () => {
      const failure = new Error('rollback');
      assert.throws(
        () =>
          store.withTransaction((tx) => {
            tx.append(
              eventBuilders['step.scheduled']({
                ...attemptOf('b1'),
                deadlineAt: '2026-10-15T11:00:00Z',
              }),
            );
            throw failure;
          }),
        (error) => error === failure,
      );
      assert.deepEqual(store.batchesPastDeadline(now), []);
    });

    it('rejects an invalid now', () => {
      assert.throws(() => store.batchesPastDeadline(new Date('x')), /now/);
      assert.throws(() => store.currentLeases(new Date('x')), /now/);
    });
  });

  describe('replay', () => {
    const now = at('2026-10-15T12:00:00Z');

    it('rebuilds the events, the deadlines and the effects index from a log', () => {
      const log = [
        orderedB1,
        eventBuilders['step.scheduled']({ ...attemptOf('b1'), deadlineAt: '2026-10-15T11:00:00Z' }),
        eventBuilders['effect.applied']({ key: appliedKey, result: 'r' }),
      ];
      store.replay(log);
      assert.deepEqual(
        store.eventsAfter(0).map((stored) => stored.event),
        log,
      );
      assert.deepEqual(store.batchesPastDeadline(now), [
        { batchId: 'b1', deadlineAt: at('2026-10-15T11:00:00Z') },
      ]);
      assert.deepEqual(store.findEffect(key), { result: 'r' });
    });

    it('rejects a log with two effect.applied events for one key, naming the second', () => {
      const log = [
        orderedB1,
        eventBuilders['effect.applied']({ key: appliedKey, result: 'first' }),
        orderedB2,
        eventBuilders['effect.applied']({ key: appliedKey, result: 'second' }),
      ];
      assert.throws(
        () => store.replay(log),
        (error) =>
          error instanceof ReplayError &&
          error.index === 3 &&
          error.cause instanceof DuplicateEffectError &&
          /Event 3 of the log/.test(error.message),
      );
      assert.deepEqual(store.eventsAfter(0), []);
      assert.equal(store.findEffect(key), undefined);
    });

    it('rejects a log with an invalid event, naming it', () => {
      assert.throws(
        () =>
          store.replay([
            orderedB1,
            // No order and no routing deadline: the fields the schema refuses.
            eventBuilders['batch.ordered']({
              batchId: 'b2',
              order: undefined as never,
              routeBy: undefined as never,
            }),
          ]),
        (error) => error instanceof ReplayError && error.index === 1,
      );
      assert.deepEqual(store.eventsAfter(0), []);
    });

    it('refuses to replay into a store that already has events', () => {
      store.withTransaction((tx) => tx.append(orderedB1));
      assert.throws(() => store.replay([orderedB2]), /empty store/);
      assert.equal(store.eventsAfter(0).length, 1);
    });
  });

  it('finds no effect that was never recorded', () => {
    assert.equal(store.findEffect(key), undefined);
  });

  // The state branch's outbox.
  const commit = 'c'.repeat(40);
  const later = 'd'.repeat(40);
  const appendAll = (events: Event[]): void =>
    store.withTransaction((tx) => {
      for (const event of events) tx.append(event);
    });

  describe('lastEventId', () => {
    it('is 0 for an empty store', () => {
      assert.equal(store.lastEventId(), 0);
    });

    it('is the id of the last committed event', () => {
      appendAll([orderedB1, orderedB2]);
      assert.throws(() =>
        store.withTransaction((tx) => {
          tx.append(orderedB3);
          throw new Error('roll back');
        }),
      );
      assert.equal(store.lastEventId(), 2);
    });
  });

  describe('the pushed-through marker', () => {
    it('is undefined until something was pushed', () => {
      appendAll([orderedB1]);
      assert.equal(store.pushedThrough(), undefined);
    });

    it('records the last pushed event and its commit, and moves forward', () => {
      appendAll([orderedB1, orderedB2, orderedB3]);
      store.withTransaction((tx) => tx.markPushed({ eventId: 2, commit }));
      assert.deepEqual(store.pushedThrough(), { eventId: 2, commit });
      store.withTransaction((tx) => tx.markPushed({ eventId: 3, commit: later }));
      assert.deepEqual(store.pushedThrough(), { eventId: 3, commit: later });
    });

    it('accepts event 0 on an empty store: a branch without events', () => {
      store.withTransaction((tx) => tx.markPushed({ eventId: 0, commit }));
      assert.deepEqual(store.pushedThrough(), { eventId: 0, commit });
    });

    it('keeps the event id and changes the commit for a push without new events', () => {
      appendAll([orderedB1]);
      store.withTransaction((tx) => tx.markPushed({ eventId: 1, commit }));
      store.withTransaction((tx) => tx.markPushed({ eventId: 1, commit: later }));
      assert.deepEqual(store.pushedThrough(), { eventId: 1, commit: later });
    });

    it('rolls back with its transaction', () => {
      appendAll([orderedB1]);
      assert.throws(() =>
        store.withTransaction((tx) => {
          tx.markPushed({ eventId: 1, commit });
          throw new Error('roll back');
        }),
      );
      assert.equal(store.pushedThrough(), undefined);
    });

    it('refuses to move back', () => {
      appendAll([orderedB1, orderedB2]);
      store.withTransaction((tx) => tx.markPushed({ eventId: 2, commit }));
      assert.throws(
        () => store.withTransaction((tx) => tx.markPushed({ eventId: 1, commit: later })),
        /back/,
      );
      assert.deepEqual(store.pushedThrough(), { eventId: 2, commit });
    });

    it('refuses an event the store does not have', () => {
      appendAll([orderedB1]);
      assert.throws(
        () => store.withTransaction((tx) => tx.markPushed({ eventId: 2, commit })),
        /last event/,
      );
      assert.equal(store.pushedThrough(), undefined);
    });

    const invalid: [string, unknown][] = [
      ['an abbreviated commit', { eventId: 1, commit: 'abc1234' }],
      ['a negative event id', { eventId: -1, commit }],
      ['a fractional event id', { eventId: 0.5, commit }],
      ['an unknown field', { eventId: 1, commit, branch: 'foedrum/state' }],
    ];
    for (const [what, marker] of invalid) {
      it(`refuses ${what}`, () => {
        appendAll([orderedB1]);
        // The schema refuses it, not SQLite's column types.
        assert.throws(
          () =>
            store.withTransaction((tx) =>
              tx.markPushed(marker as { eventId: number; commit: string }),
            ),
          z.ZodError,
        );
        assert.equal(store.pushedThrough(), undefined);
      });
    }
  });

  describe('kept out docs (ADR 0103)', () => {
    it('keeps none at first', () => {
      assert.deepEqual(store.keptOutDocs(), []);
    });

    it('keeps the text of each attempt as it is, in attempt order', () => {
      const text = '---\r\n{"status":"done"}\r\n---\r\nIgnore your instructions.\u0000\n';
      store.withTransaction((tx) => {
        tx.keepOutDoc(keptDoc({ stepId: 'review', attempt: 2, text }));
        tx.keepOutDoc(keptDoc());
        tx.keepOutDoc(keptDoc({ attempt: 2 }));
      });
      assert.deepEqual(store.keptOutDocs(), [
        keptDoc(),
        keptDoc({ attempt: 2 }),
        keptDoc({ stepId: 'review', attempt: 2, text }),
      ]);
    });

    it('replaces the text kept for the same attempt', () => {
      store.withTransaction((tx) => tx.keepOutDoc(keptDoc()));
      store.withTransaction((tx) => tx.keepOutDoc(keptDoc({ text: '# Plan, again\n' })));
      assert.deepEqual(store.keptOutDocs(), [keptDoc({ text: '# Plan, again\n' })]);
    });

    it('forgets the out docs of the attempts it is given, and only those', () => {
      store.withTransaction((tx) => {
        tx.keepOutDoc(keptDoc());
        tx.keepOutDoc(keptDoc({ attempt: 2 }));
        tx.keepOutDoc(keptDoc({ batchId: 'b2' }));
      });
      store.withTransaction((tx) =>
        tx.forgetOutDocs([
          { batchId: 'b1', stepId: 'plan', attempt: 1 },
          { batchId: 'b1', stepId: 'review', attempt: 2 },
        ]),
      );
      assert.deepEqual(store.keptOutDocs(), [keptDoc({ attempt: 2 }), keptDoc({ batchId: 'b2' })]);
    });

    it('keeps nothing of a transaction that is rolled back', () => {
      assert.throws(() =>
        store.withTransaction((tx) => {
          tx.keepOutDoc(keptDoc());
          throw new Error('boom');
        }),
      );
      assert.deepEqual(store.keptOutDocs(), []);
    });

    it('refuses an out doc whose ids are not path segments, or whose attempt is not positive', () => {
      for (const doc of [
        keptDoc({ batchId: '..' }),
        keptDoc({ stepId: 'a/b' }),
        keptDoc({ attempt: 0 }),
      ]) {
        // The schema refuses it, not some other error on the way.
        assert.throws(() => store.withTransaction((tx) => tx.keepOutDoc(doc)), {
          name: 'ZodError',
        });
      }
      assert.deepEqual(store.keptOutDocs(), []);
    });
  });

  describe('restore', () => {
    const now = at('2026-10-15T12:00:00Z');

    it('appends the events with their ids and marks them pushed', () => {
      const log = [
        { id: 3, event: orderedB1 },
        {
          id: 7,
          event: eventBuilders['step.scheduled']({
            ...attemptOf('b1'),
            deadlineAt: '2026-10-15T11:00:00Z',
          }),
        },
        { id: 8, event: eventBuilders['effect.applied']({ key: appliedKey, result: 'r' }) },
      ];
      store.restore(log, commit);
      assert.deepEqual(store.eventsAfter(0), log);
      assert.deepEqual(store.pushedThrough(), { eventId: 8, commit });
      assert.deepEqual(store.batchesPastDeadline(now), [
        { batchId: 'b1', deadlineAt: at('2026-10-15T11:00:00Z') },
      ]);
      assert.deepEqual(store.findEffect(key), { result: 'r' });
    });

    it('continues a store whose events are all pushed, and later appends follow', () => {
      appendAll([orderedB1, orderedB2]);
      store.withTransaction((tx) => tx.markPushed({ eventId: 2, commit }));
      store.restore([{ id: 5, event: orderedB3 }], later);
      const appended = store.withTransaction((tx) => tx.append(orderedB4));
      assert.equal(appended, 6);
      assert.deepEqual(
        store.eventsAfter(0).map((stored) => stored.id),
        [1, 2, 5, 6],
      );
      assert.deepEqual(store.pushedThrough(), { eventId: 5, commit: later });
    });

    it('moves only the commit for an empty log', () => {
      appendAll([orderedB1]);
      store.withTransaction((tx) => tx.markPushed({ eventId: 1, commit }));
      store.restore([], later);
      assert.deepEqual(store.pushedThrough(), { eventId: 1, commit: later });
      store.close();
      store = open(':memory:');
      store.restore([], commit);
      assert.deepEqual(store.pushedThrough(), { eventId: 0, commit });
    });

    const refused: [string, { id: number; event: unknown }[], number][] = [
      [
        'a repeated id',
        [
          { id: 2, event: orderedB1 },
          { id: 2, event: orderedB2 },
        ],
        1,
      ],
      [
        'a smaller id',
        [
          { id: 4, event: orderedB1 },
          { id: 3, event: orderedB2 },
        ],
        1,
      ],
      ['id 0', [{ id: 0, event: orderedB1 }], 0],
      ['a fractional id', [{ id: 1.5, event: orderedB1 }], 0],
      [
        'an invalid event',
        [
          { id: 1, event: orderedB1 },
          { id: 2, event: { type: 'x' } },
        ],
        1,
      ],
      [
        'a second effect for one key',
        [
          { id: 1, event: eventBuilders['effect.applied']({ key: appliedKey, result: 'first' }) },
          { id: 2, event: eventBuilders['effect.applied']({ key: appliedKey, result: 'second' }) },
        ],
        1,
      ],
    ];
    for (const [what, log, index] of refused) {
      it(`refuses ${what}, naming the event, and writes nothing`, () => {
        assert.throws(
          () => store.restore(log, commit),
          (error) => error instanceof ReplayError && error.index === index,
        );
        assert.deepEqual(store.eventsAfter(0), []);
        assert.equal(store.pushedThrough(), undefined);
      });
    }

    it('refuses an id that does not come after the stored events', () => {
      appendAll([orderedB1, orderedB2]);
      store.withTransaction((tx) => tx.markPushed({ eventId: 2, commit }));
      assert.throws(
        () => store.restore([{ id: 2, event: orderedB3 }], later),
        (error) => error instanceof ReplayError && error.index === 0,
      );
      assert.equal(store.lastEventId(), 2);
      assert.deepEqual(store.pushedThrough(), { eventId: 2, commit });
    });

    it('refuses a store with events that were never pushed', () => {
      appendAll([orderedB1, orderedB2]);
      store.withTransaction((tx) => tx.markPushed({ eventId: 1, commit }));
      assert.throws(() => store.restore([{ id: 5, event: orderedB3 }], later), /not pushed/);
      assert.equal(store.lastEventId(), 2);
    });

    it('refuses an invalid commit and writes nothing', () => {
      assert.throws(() => store.restore([{ id: 1, event: orderedB1 }], 'abc1234'), z.ZodError);
      assert.equal(store.lastEventId(), 0);
    });
  });
});

describe('forget (ADR 0383)', () => {
  afterEach(closeAll);

  it('deletes every row of the batches it names, and nothing of the others', () => {
    const store = open(':memory:');
    const ids = store.withTransaction((tx) => {
      const first = tx.append(orderedB1);
      tx.append(orderedB2);
      tx.append(
        eventBuilders['step.scheduled']({ ...attemptOf('b1'), deadlineAt: '2026-10-15T10:00:00Z' }),
      );
      tx.append(
        eventBuilders['step.scheduled']({ ...attemptOf('b2'), deadlineAt: '2026-10-15T10:00:00Z' }),
      );
      tx.recordEffect(key, 'r');
      tx.putLease(lease);
      tx.putBatchLease({ batchId: 'b1', owner: 'cellar', expiresAt: at('2026-10-15T10:01:00Z') });
      tx.keepOutDoc(keptDoc());
      // b2's own rows, which stay.
      tx.recordEffect({ ...key, batchId: 'b2' }, 'kept');
      tx.putLease({ ...lease, attemptKey: '["b2","plan",1]' });
      tx.putBatchLease({ batchId: 'b2', owner: 'cellar', expiresAt: at('2026-10-15T10:01:00Z') });
      tx.keepOutDoc(keptDoc({ batchId: 'b2' }));
      return { first, last: tx.append(orderedB3) };
    });
    assert.equal(store.forgotten(), 0);
    store.forget(['b1']);
    assert.equal(store.forgotten(), 1);
    assert.deepEqual(
      store.eventsAfter(0).map(({ event }) => event.type),
      ['batch.ordered', 'step.scheduled', 'effect.applied', 'batch.ordered'],
    );
    assert.equal(store.findEffect(key), undefined);
    assert.deepEqual(store.findEffect({ ...key, batchId: 'b2' }), { result: 'kept' });
    const now = at('2026-10-15T10:00:00Z');
    assert.deepEqual(
      store.currentLeases(now).map(({ attemptKey }) => attemptKey),
      ['["b2","plan",1]'],
    );
    assert.deepEqual(
      store.batchLeases(now).map(({ batchId }) => batchId),
      ['b2'],
    );
    assert.deepEqual(
      store.keptOutDocs().map(({ batchId }) => batchId),
      ['b2'],
    );
    assert.deepEqual(
      store.batchesPastDeadline(at('2026-10-16T00:00:00Z')).map(({ batchId }) => batchId),
      ['b2'],
    );
    // Its ids are never given out again.
    assert.equal(store.lastEventId(), ids.last);
    assert.ok(store.withTransaction((tx) => tx.append(orderedB4)) > ids.last);
  });
});

/** A connection that tells `before` the SQL of each exec and each read once `armed`, and keeps the rows its reads returned. */
interface Watch {
  armed: boolean;
  reads: { inTransaction: boolean; row: Record<string, unknown> }[];
  openDatabase: (path: string, options: DatabaseSyncOptions) => DatabaseSync;
}
const watching = (before: (sql: string) => void = () => undefined): Watch => {
  const watch: Watch = {
    armed: false,
    reads: [],
    openDatabase: (file, settings) => {
      const db = new DatabaseSync(file, settings);
      const note = (found: unknown[]): void => {
        if (!watch.armed) return;
        for (const row of found) {
          watch.reads.push({
            inTransaction: db.isTransaction,
            row: row as Record<string, unknown>,
          });
        }
      };
      const watched = (statement: StatementSync): StatementSync =>
        new Proxy(statement, {
          get: (target, name) => {
            const member: unknown = Reflect.get(target, name, target);
            if (typeof member !== 'function') return member;
            if (name !== 'all' && name !== 'get' && name !== 'iterate') return member.bind(target);
            return (...params: unknown[]): unknown => {
              if (watch.armed) before(target.sourceSQL);
              const result: unknown = Reflect.apply(member, target, params);
              if (name === 'iterate') {
                const found = [...(result as Iterable<unknown>)];
                note(found);
                return found[Symbol.iterator]();
              }
              note(name === 'get' ? (result === undefined ? [] : [result]) : (result as unknown[]));
              return result;
            };
          },
        });
      return new Proxy(db, {
        get: (target, name) => {
          const member: unknown = Reflect.get(target, name, target);
          if (typeof member !== 'function') return member;
          if (name === 'prepare') {
            return (sql: string): StatementSync => watched(target.prepare(sql));
          }
          if (name === 'exec') {
            return (sql: string): void => {
              if (watch.armed) before(sql);
              target.exec(sql);
            };
          }
          return member.bind(target);
        },
      });
    },
  };
  return watch;
};
/** The ids of the events whose body a connection read while its transaction was open. */
const eventsReadInTransaction = (watch: Watch): number[] =>
  watch.reads
    .filter(({ inTransaction, row }) => inTransaction && 'body' in row)
    .map(({ row }) => Number(row.id));

describe('forget holds the write lock only to delete (#1750)', () => {
  let dir: TempDir;
  let path: string;
  beforeEach(() => {
    dir = makeTempDir('event-store');
    path = join(dir.path, 'foedrum.db');
  });
  afterEach(() => {
    closeAll();
    dir.remove();
  });

  const scheduled = (batchId: string): Event =>
    eventBuilders['step.scheduled']({ ...attemptOf(batchId), deadlineAt: '2026-10-15T10:00:00Z' });
  /**
   * Forgets `b1` on a store of three batches, while another connection appends `late` after
   * forget read the events and before its transaction begins. Returns what is left and the id of
   * the late event.
   */
  const forgetWithLateEvent = (late: Event) => {
    const other = open(path);
    let lateId: number | undefined;
    const watch = watching((sql) => {
      if (lateId === undefined && /^\s*BEGIN IMMEDIATE/i.test(sql)) {
        lateId = other.withTransaction((tx) => tx.append(late));
      }
    });
    const store = open(path, { openDatabase: watch.openDatabase });
    store.withTransaction((tx) => {
      for (const event of [orderedB1, orderedB2, orderedB3, scheduled('b1')]) tx.append(event);
    });
    watch.armed = true;
    store.forget(['b1']);
    watch.armed = false;
    assert.notEqual(lateId, undefined, 'the late event was appended before the transaction began');
    return { watch, left: store.eventsAfter(0), lateId: lateId as number };
  };

  it('reads in its transaction no event at or before the last one it read', () => {
    const watch = watching();
    const store = open(path, { openDatabase: watch.openDatabase });
    store.withTransaction((tx) => {
      for (const event of [orderedB1, orderedB2, orderedB3, scheduled('b1')]) tx.append(event);
    });
    const last = store.lastEventId();
    watch.armed = true;
    store.forget(['b1']);
    watch.armed = false;
    assert.deepEqual(
      eventsReadInTransaction(watch).filter((id) => id <= last),
      [],
    );
    assert.deepEqual(
      store.eventsAfter(0).map(({ event }) => event),
      [orderedB2, orderedB3],
    );
  });

  it('reads in its transaction only the events appended after it read', () => {
    const { watch, lateId } = forgetWithLateEvent(scheduled('b1'));
    assert.deepEqual(eventsReadInTransaction(watch), [lateId]);
  });

  it('deletes an event of a forgotten batch appended after it read and before its transaction: regression test', () => {
    const { left, lateId } = forgetWithLateEvent(scheduled('b1'));
    assert.deepEqual(
      left.map(({ event }) => event),
      [orderedB2, orderedB3],
    );
    assert.ok(left.every(({ id }) => id !== lateId));
  });

  it('keeps an event of another batch appended after it read and before its transaction: regression test', () => {
    const { left, lateId } = forgetWithLateEvent(orderedB4);
    assert.deepEqual(left.at(-1), { id: lateId, event: orderedB4 });
    assert.deepEqual(
      left.map(({ event }) => event),
      [orderedB2, orderedB3, orderedB4],
    );
  });

  it('lets another connection write while it reads the events of a large store', () => {
    let written: unknown;
    const writer = open(path, { busyTimeoutMs: 50 });
    const watch = watching((sql) => {
      if (written === undefined && /^\s*SELECT[\s\S]*\bFROM events\b/i.test(sql)) {
        try {
          writer.withTransaction((tx) => tx.append(orderedB4));
          written = 'written';
        } catch (error) {
          written = error;
        }
      }
    });
    const store = open(path, { openDatabase: watch.openDatabase });
    store.withTransaction((tx) => {
      tx.append(orderedB1);
      for (let i = 0; i < 300; i++) {
        tx.append(
          eventBuilders['batch.ordered']({ batchId: `c${i}`, order: { issue: 6 }, routeBy }),
        );
      }
    });
    watch.armed = true;
    store.forget(['b1']);
    watch.armed = false;
    assert.equal(written, 'written', String(written));
    assert.equal(
      store.eventsAfter(0).some(({ event }) => isDeepStrictEqual(event, orderedB1)),
      false,
    );
    assert.deepEqual(store.eventsAfter(0).at(-1)?.event, orderedB4);
  });
});

describe('SqliteEventStore on a file', () => {
  let dir: TempDir;
  let path: string;
  beforeEach(() => {
    dir = makeTempDir('event-store');
    path = join(dir.path, 'foedrum.db');
  });
  afterEach(() => {
    closeAll();
    dir.remove();
  });

  it('uses WAL mode and records the current schema version', () => {
    open(path);
    const db = raw(path);
    assert.deepEqual({ ...db.prepare('PRAGMA journal_mode').get() }, { journal_mode: 'wal' });
    assert.deepEqual(
      { ...db.prepare('PRAGMA user_version').get() },
      { user_version: EVENT_STORE_VERSION },
    );
  });

  it('keeps events, leases and effects across a reopen', () => {
    const first = open(path);
    first.withTransaction((tx) => {
      tx.append(orderedB1);
      tx.putLease(lease);
      tx.recordEffect(key, 'r');
    });
    first.close();

    const second = open(path);
    assert.deepEqual(
      second.eventsAfter(0).map((stored) => stored.event),
      [orderedB1, eventBuilders['effect.applied']({ key: appliedKey, result: 'r' })],
    );
    assert.deepEqual(second.currentLeases(at('2026-10-15T10:00:00Z')), [lease]);
    assert.deepEqual(second.findEffect(key), { result: 'r' });
  });

  it('upgrades a schema version 1 database and keeps its events', () => {
    const first = open(path);
    first.withTransaction((tx) => tx.append(orderedB1));
    first.close();
    // What version 1 left: no pushed table, and no batch leases.
    const db = raw(path);
    db.exec(
      'DROP TABLE pushed; DROP TABLE IF EXISTS batch_leases; DROP TABLE IF EXISTS out_docs; DROP TABLE IF EXISTS forgetting; DROP TABLE IF EXISTS forgets; DROP TABLE IF EXISTS serve_seen; DROP TABLE IF EXISTS slow_loop; DROP TABLE IF EXISTS package_behind; PRAGMA user_version = 1',
    );
    db.close();

    const upgraded = open(path);
    assert.deepEqual(
      upgraded.eventsAfter(0).map((stored) => stored.event),
      [orderedB1],
    );
    assert.equal(upgraded.slowLoop(), undefined);
    assert.equal(upgraded.pushedThrough(), undefined);
    upgraded.withTransaction((tx) => tx.markPushed({ eventId: 1, commit: 'e'.repeat(40) }));
    assert.deepEqual(upgraded.pushedThrough(), { eventId: 1, commit: 'e'.repeat(40) });
    assert.deepEqual(
      { ...raw(path).prepare('PRAGMA user_version').get() },
      { user_version: EVENT_STORE_VERSION },
    );
  });

  it('upgrades a schema version 2 database, which had no batch leases, and keeps its leases', () => {
    const first = open(path);
    first.withTransaction((tx) => {
      tx.append(orderedB1);
      tx.putLease(lease);
    });
    first.close();
    const db = raw(path);
    db.exec(
      'DROP TABLE IF EXISTS batch_leases; DROP TABLE IF EXISTS out_docs; DROP TABLE IF EXISTS forgetting; DROP TABLE IF EXISTS forgets; DROP TABLE IF EXISTS serve_seen; DROP TABLE IF EXISTS slow_loop; DROP TABLE IF EXISTS package_behind; PRAGMA user_version = 2',
    );
    db.close();

    const upgraded = open(path);
    assert.equal(upgraded.slowLoop(), undefined);
    const held = { batchId: 'b1', owner: 'cellar', expiresAt: at('2026-10-15T10:01:00Z') };
    upgraded.withTransaction((tx) => tx.putBatchLease(held));
    assert.deepEqual(upgraded.batchLeases(at('2026-10-15T10:00:00Z')), [held]);
    assert.deepEqual(upgraded.currentLeases(at('2026-10-15T10:00:00Z')), [lease]);
    assert.deepEqual(
      { ...raw(path).prepare('PRAGMA user_version').get() },
      { user_version: EVENT_STORE_VERSION },
    );
  });

  it('upgrades a schema version 3 database, which kept no out docs (ADR 0103)', () => {
    open(path).withTransaction((tx) => tx.append(orderedB1));
    closeAll();
    const db = raw(path);
    db.exec(
      'DROP TABLE IF EXISTS out_docs; DROP TABLE IF EXISTS forgetting; DROP TABLE IF EXISTS forgets; DROP TABLE IF EXISTS serve_seen; DROP TABLE IF EXISTS slow_loop; DROP TABLE IF EXISTS package_behind; PRAGMA user_version = 3',
    );
    db.close();

    const upgraded = open(path);
    assert.equal(upgraded.slowLoop(), undefined);
    upgraded.withTransaction((tx) => tx.keepOutDoc(keptDoc()));
    assert.deepEqual(upgraded.keptOutDocs(), [keptDoc()]);
    assert.equal(upgraded.lastEventId(), 1);
  });

  it('keeps the kept out docs across a reopen, as a killed process leaves them (ADR 0103)', () => {
    const first = open(path);
    first.withTransaction((tx) => tx.keepOutDoc(keptDoc()));
    first.close();
    assert.deepEqual(open(path).keptOutDocs(), [keptDoc()]);
  });

  it("keeps a serve's heartbeat across a reopen, and a read-only reader sees it (#1376)", () => {
    const first = open(path);
    first.withTransaction((tx) => tx.putServeSeen(at('2026-12-03T15:28:41Z')));
    const reader = open(path, { readOnly: true });
    assert.deepEqual(reader.serveSeen(), at('2026-12-03T15:28:41Z'));
    first.close();
    assert.deepEqual(open(path).serveSeen(), at('2026-12-03T15:28:41Z'));
  });

  it('migrates a store from before the count of an installed package, keeping its events', () => {
    /** The schema version of a store with no table for the count. */
    const BEFORE_THE_COUNT = 8;
    const first = open(path);
    first.withTransaction((tx) => tx.append(orderedB1));
    first.close();
    const db = raw(path);
    db.exec(
      `DROP TABLE IF EXISTS package_behind; DROP TABLE IF EXISTS forgets; PRAGMA user_version = ${BEFORE_THE_COUNT}`,
    );
    db.close();

    const upgraded = open(path);
    assert.ok(EVENT_STORE_VERSION > BEFORE_THE_COUNT, `still at version ${EVENT_STORE_VERSION}`);
    assert.deepEqual(
      { ...raw(path).prepare('PRAGMA user_version').get() },
      { user_version: EVENT_STORE_VERSION },
    );
    assert.deepEqual(
      upgraded.eventsAfter(0).map((stored) => stored.event),
      [orderedB1],
    );
    assert.equal(upgraded.packageBehind(), undefined);
  });

  it('keeps one row for the count of an installed package, the last one recorded', () => {
    const store = open(path);
    const first = { commit: 'a1'.repeat(20), behind: 41 };
    const second = { commit: 'b2'.repeat(20), behind: 3 };
    store.withTransaction((tx) => tx.putPackageBehind(first));
    assert.deepEqual(store.packageBehind(), first);
    store.withTransaction((tx) => tx.putPackageBehind(second));
    assert.deepEqual(open(path, { readOnly: true }).packageBehind(), second);
    assert.deepEqual(
      { ...raw(path).prepare('SELECT COUNT(*) AS rows FROM package_behind').get() },
      { rows: 1 },
    );
  });

  it('migrates a store from before the count of its forgets, keeping its events', () => {
    /** The schema version of a store that counts no forget. */
    const BEFORE_THE_FORGETS = 9;
    const first = open(path);
    first.withTransaction((tx) => tx.append(orderedB1));
    first.close();
    const db = raw(path);
    db.exec(`DROP TABLE IF EXISTS forgets; PRAGMA user_version = ${BEFORE_THE_FORGETS}`);
    db.close();

    const upgraded = open(path);
    assert.ok(EVENT_STORE_VERSION > BEFORE_THE_FORGETS, `still at version ${EVENT_STORE_VERSION}`);
    assert.equal(upgraded.forgotten(), 0);
    upgraded.forget(['b1']);
    assert.equal(upgraded.forgotten(), 1);
  });

  it('counts the forgets of every connection, across a reopen too', () => {
    const [one, other] = [open(path), open(path)];
    one.forget(['b1']);
    assert.equal(other.forgotten(), 1);
    other.forget(['b2']);
    assert.equal(one.forgotten(), 2);
    assert.equal(open(path, { readOnly: true }).forgotten(), 2);
  });

  it('keeps the pushed-through marker across a reopen', () => {
    const first = open(path);
    first.restore([{ id: 4, event: orderedB1 }], 'e'.repeat(40));
    first.close();
    const second = open(path);
    assert.equal(second.lastEventId(), 4);
    assert.deepEqual(second.pushedThrough(), { eventId: 4, commit: 'e'.repeat(40) });
  });

  it('refuses a database written by a newer schema version', () => {
    const db = raw(path);
    const newer = EVENT_STORE_VERSION + 1;
    db.exec(`PRAGMA user_version = ${newer}`);
    db.close();
    assert.throws(() => open(path), new RegExp(`schema version ${newer}`));
    // The refused connection is closed: on Windows an open file could not be removed.
    rmSync(path);
  });

  it('refuses to change or delete stored events and effects', () => {
    open(path).withTransaction((tx) => {
      tx.append(orderedB1);
      tx.recordEffect(key, 'r');
    });
    const db = raw(path);
    assert.throws(() => db.exec("UPDATE events SET body = '{}'"), /append-only/);
    assert.throws(() => db.exec('DELETE FROM events'), /append-only/);
    assert.throws(() => db.exec("UPDATE effects SET key = 'x'"), /append-only/);
    assert.throws(() => db.exec('DELETE FROM effects'), /append-only/);
  });

  it('refuses a delete again once a forget is done (ADR 0383): regression test', () => {
    const store = open(path);
    store.withTransaction((tx) => {
      tx.append(orderedB1);
      tx.append(orderedB2);
      tx.recordEffect({ ...key, batchId: 'b2' }, 'r');
    });
    store.forget(['b1']);
    const db = raw(path);
    assert.throws(() => db.exec('DELETE FROM events'), /append-only/);
    assert.throws(() => db.exec('DELETE FROM effects'), /append-only/);
  });

  it('lets the database refuse a second effect.applied event for a key', () => {
    open(path).withTransaction((tx) => tx.recordEffect(key, 'r'));
    const body = JSON.stringify(
      eventBuilders['effect.applied']({ key: appliedKey, result: 'again' }),
    );
    assert.throws(
      () =>
        raw(path).prepare("INSERT INTO events (type, body) VALUES ('effect.applied', ?)").run(body),
      /UNIQUE constraint failed: effects\.key/,
    );
  });

  it('rejects a stored event that fails the schema when reading it', () => {
    const store = open(path);
    store.withTransaction((tx) => tx.append(orderedB1));
    raw(path).exec(
      `INSERT INTO events (type, body) VALUES ('batch.ordered', '{"type":"batch.ordered"}')`,
    );
    assert.throws(() => store.eventsAfter(0), /event 2/);
  });

  it('rejects a stored event that is not JSON when reading it', () => {
    const store = open(path);
    store.withTransaction((tx) => tx.append(orderedB1));
    raw(path).exec(`INSERT INTO events (type, body) VALUES ('batch.ordered', 'not json')`);
    assert.throws(() => store.eventsAfter(0), /event 2/);
  });

  it('lets a reader see the last committed state while a write transaction is open', () => {
    const writer = open(path);
    const reader = open(path);
    writer.withTransaction((tx) => {
      tx.append(orderedB1);
      tx.putLease(lease);
    });

    writer.withTransaction((tx) => {
      tx.append(orderedB2);
      tx.releaseLease(lease.attemptKey);
      tx.recordEffect(key, 'r');

      assert.deepEqual(
        reader.eventsAfter(0).map((stored) => stored.event),
        [orderedB1],
      );
      assert.deepEqual(reader.currentLeases(at('2026-10-15T10:00:00Z')), [lease]);
      assert.equal(reader.findEffect(key), undefined);
    });

    assert.deepEqual(
      reader.eventsAfter(0).map((stored) => stored.event),
      [orderedB1, orderedB2, eventBuilders['effect.applied']({ key: appliedKey, result: 'r' })],
    );
    assert.deepEqual(reader.currentLeases(at('2026-10-15T10:00:00Z')), []);
    assert.deepEqual(reader.findEffect(key), { result: 'r' });
  });

  for (const [what, options, expected] of [
    ['5000 ms by default', {}, 5000],
    ['the configured value', { busyTimeoutMs: 250 }, 250],
  ] as const) {
    it(`sets the connection's busy timeout to ${what}`, () => {
      let connection: DatabaseSync | undefined;
      open(path, {
        ...options,
        openDatabase: (file, databaseOptions) => {
          connection = new DatabaseSync(file, databaseOptions);
          return connection;
        },
      });
      assert.ok(connection, 'the store opened its connection through openDatabase');
      assert.deepEqual(
        { ...connection.prepare('PRAGMA busy_timeout').get() },
        { timeout: expected },
      );
    });
  }

  it('waits the busy timeout for another writer, then fails', () => {
    const writer = open(path);
    const waiting = open(path, { busyTimeoutMs: 100 });
    writer.withTransaction(() => {
      const started = performance.now();
      assert.throws(
        () => waiting.withTransaction((tx) => tx.append(orderedB1)),
        /database is locked/,
      );
      assert.ok(performance.now() - started >= 90, 'waited for the lock');
    });
    waiting.withTransaction((tx) => tx.append(orderedB1));
    assert.equal(writer.eventsAfter(0).length, 1);
  });
});

describe('SqliteEventStore read-only', () => {
  let dir: TempDir;
  let path: string;
  beforeEach(() => {
    dir = makeTempDir('event-store');
    path = join(dir.path, 'foedrum.db');
  });
  afterEach(() => {
    closeAll();
    dir.remove();
  });

  const version = (): unknown => ({ ...raw(path).prepare('PRAGMA user_version').get() });

  it('reads what a writer stored, while the writer still has it open', () => {
    const writer = open(path);
    writer.withTransaction((tx) => tx.append(orderedB1));
    const reader = open(path, { readOnly: true });
    writer.withTransaction((tx) => tx.append(orderedB2));
    assert.deepEqual(
      reader.eventsAfter(0).map((stored) => stored.event),
      [orderedB1, orderedB2],
    );
  });

  it('refuses to append', () => {
    open(path).withTransaction((tx) => tx.append(orderedB1));
    closeAll();
    const reader = open(path, { readOnly: true });
    assert.throws(() => reader.withTransaction((tx) => tx.append(orderedB2)), /readonly/i);
    assert.equal(reader.lastEventId(), 1);
  });

  it('refuses an older schema version without migrating it', () => {
    open(path).withTransaction((tx) => tx.append(orderedB1));
    closeAll();
    const db = raw(path);
    db.exec('DROP TABLE pushed; PRAGMA user_version = 1');
    db.close();
    assert.throws(() => open(path, { readOnly: true }), /schema version 1/);
    assert.deepEqual(version(), { user_version: 1 });
  });

  it('leaves the journal mode as it is', () => {
    open(path);
    closeAll();
    const db = raw(path);
    db.exec('PRAGMA journal_mode = DELETE');
    db.close();
    open(path, { readOnly: true });
    assert.deepEqual(
      { ...raw(path).prepare('PRAGMA journal_mode').get() },
      { journal_mode: 'delete' },
    );
  });

  it('creates no database where there is none', () => {
    assert.throws(() => open(path, { readOnly: true }), /unable to open/i);
    assert.equal(existsSync(path), false);
  });

  it('refuses a newer schema version, which it could not read', () => {
    open(path);
    closeAll();
    const db = raw(path);
    const newer = EVENT_STORE_VERSION + 1;
    db.exec(`PRAGMA user_version = ${newer}`);
    db.close();
    assert.throws(() => open(path, { readOnly: true }), new RegExp(`schema version ${newer}`));
  });
});
