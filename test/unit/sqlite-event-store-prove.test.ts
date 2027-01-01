import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { EventStore } from '../../src/engine/event-store.ts';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { eventBuilders } from '../helpers/events.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const now = new Date('2026-10-15T12:00:00Z');
const attemptOf = (attempt: number, stepId = 'prove') => ({ batchId: 'b1', stepId, attempt });
const scheduled = (attempt: number, deadlineAt: string, stepId = 'prove') =>
  eventBuilders['step.scheduled']({ ...attemptOf(attempt, stepId), deadlineAt });
const chosen = (attempt: number) => eventBuilders['proof.chosen'](attemptOf(attempt));
const dueOf = (store: EventStore) => store.batchesPastDeadline(now).map((due) => due.deadlineAt);

describe('the deadlines index of prove attempts that run side by side', () => {
  let store: EventStore;
  beforeEach(() => {
    store = openSqliteEventStore(':memory:');
  });
  afterEach(() => store.close());

  it('keeps the deadline of the earlier prove attempt when the later one finishes', () => {
    store.withTransaction((tx) => {
      tx.append(scheduled(1, '2026-10-15T11:00:00Z'));
      tx.append(chosen(1));
      tx.append(scheduled(2, '2026-10-15T13:00:00Z'));
      tx.append(chosen(2));
      tx.append(
        eventBuilders['step.finished']({ ...attemptOf(2), outcome: { kind: 'cancelled' } }),
      );
    });
    assert.deepEqual(dueOf(store), [new Date('2026-10-15T11:00:00Z')]);
  });

  it('clears the earlier prove attempt when it finishes, and keeps the later one', () => {
    store.withTransaction((tx) => {
      tx.append(scheduled(1, '2026-10-15T11:00:00Z'));
      tx.append(chosen(1));
      tx.append(scheduled(2, '2026-10-15T11:30:00Z'));
      tx.append(chosen(2));
      tx.append(
        eventBuilders['step.finished']({ ...attemptOf(1), outcome: { kind: 'cancelled' } }),
      );
    });
    assert.deepEqual(dueOf(store), [new Date('2026-10-15T11:30:00Z')]);
  });

  it('gives each prove attempt its own new deadline when a pause is lifted', () => {
    store.withTransaction((tx) => {
      tx.append(scheduled(1, '2026-10-15T11:00:00Z'));
      tx.append(chosen(1));
      tx.append(scheduled(2, '2026-10-15T11:30:00Z'));
      tx.append(chosen(2));
      tx.append(
        eventBuilders['step.rescheduled']({ ...attemptOf(1), deadlineAt: '2026-10-15T14:00:00Z' }),
      );
      tx.append(
        eventBuilders['step.rescheduled']({ ...attemptOf(2), deadlineAt: '2026-10-15T15:00:00Z' }),
      );
    });
    assert.deepEqual(dueOf(store), []);
  });

  it('still replaces the earlier attempt of a step that proves nothing', () => {
    store.withTransaction((tx) => {
      tx.append(scheduled(1, '2026-10-15T11:00:00Z', 'crop'));
      tx.append(scheduled(2, '2026-10-15T13:00:00Z', 'crop'));
    });
    assert.deepEqual(dueOf(store), []);
  });
});

describe('the deadlines table of a store from before prove attempts', () => {
  let dir: TempDir;
  beforeEach(() => {
    dir = makeTempDir('event-store-prove');
  });
  afterEach(() => dir.remove());

  it('keeps its rows when the key gains the attempt, so two attempts of a step hold two rows', () => {
    const path = join(dir.path, 'foedrum.db');
    openSqliteEventStore(path).close();
    const old = new DatabaseSync(path);
    // Version 7 had the key without the attempt; the tables made after it go.
    old.exec(
      `DROP TABLE IF EXISTS package_behind;
       DROP TABLE IF EXISTS forgets;
       DROP TABLE deadlines;
       CREATE TABLE deadlines (
         batch_id TEXT NOT NULL, step_id TEXT NOT NULL, attempt INTEGER NOT NULL,
         deadline_at INTEGER NOT NULL, PRIMARY KEY (batch_id, step_id)
       ) STRICT;
       INSERT INTO deadlines VALUES ('b1', 'prove', 1, ${Date.parse('2026-10-15T11:00:00Z')});
       PRAGMA user_version = 7`,
    );
    old.close();

    const upgraded = openSqliteEventStore(path);
    try {
      assert.deepEqual(dueOf(upgraded), [new Date('2026-10-15T11:00:00Z')]);
      upgraded.withTransaction((tx) => {
        tx.append(scheduled(2, '2026-10-15T11:30:00Z'));
        tx.append(chosen(2));
        tx.append(
          eventBuilders['step.finished']({ ...attemptOf(1), outcome: { kind: 'cancelled' } }),
        );
      });
      assert.deepEqual(dueOf(upgraded), [new Date('2026-10-15T11:30:00Z')]);
    } finally {
      upgraded.close();
    }
  });
});
