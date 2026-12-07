// `isSqliteBusy` (#1623): SQLITE_BUSY in its primary code and in the extended codes that keep it in
// their low byte, from a real store's lock failure and from the codes SQLite names.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { openSqliteEventStore } from '../../src/engine/sqlite-event-store.ts';
import { isSqliteBusy } from '../../src/platform/errors.ts';
import { makeTempDir } from '../helpers/temp-dir.ts';

const withCode = (errcode: unknown): Error => Object.assign(new Error('x'), { errcode });

describe('isSqliteBusy', () => {
  it('is true for the lock failure of a real store', () => {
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
      assert.equal(isSqliteBusy(failure), true);
    } finally {
      waiting.close();
      holder.close();
      dir.remove();
    }
  });

  it('is true for the extended busy codes: recovery, snapshot and timeout', () => {
    for (const code of [261, 517, 773]) assert.equal(isSqliteBusy(withCode(code)), true, `${code}`);
  });

  it('is false for another code, one that only shares the low byte of a non-busy one, and no code', () => {
    // 6 is SQLITE_LOCKED, 19 SQLITE_CONSTRAINT, 1555 SQLITE_CONSTRAINT_PRIMARYKEY.
    for (const code of [6, 19, 1555]) assert.equal(isSqliteBusy(withCode(code)), false, `${code}`);
    assert.equal(isSqliteBusy(withCode('5')), false);
    assert.equal(isSqliteBusy(new Error('database is locked')), false);
    assert.equal(isSqliteBusy('database is locked'), false);
  });
});
