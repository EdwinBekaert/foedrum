// What the real store throws when another connection holds the write lock, taken from a real one.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { makeTempDir } from './temp-dir.ts';

const lockFailure = (): Error => {
  const dir = makeTempDir('sqlite-busy');
  const holder = openSqliteEventStore(join(dir.path, 'foedrum.db'));
  const waiting = openSqliteEventStore(join(dir.path, 'foedrum.db'), { busyTimeoutMs: 1 });
  try {
    let failure: unknown;
    holder.withTransaction(() => {
      try {
        waiting.withTransaction(() => undefined);
      } catch (error) {
        failure = error;
      }
    });
    assert.ok(failure instanceof Error, 'the second writer got an error');
    assert.match(failure.message, /database is locked/);
    return failure;
  } finally {
    waiting.close();
    holder.close();
    dir.remove();
  }
};
const failure = lockFailure();

/** The SQLITE_BUSY error a write gets while a command holds the lock. */
export const sqliteBusy = (): Error => failure;
