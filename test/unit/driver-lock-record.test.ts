// The counts a driver records in its holder file while it runs (#1758, amends ADR 1399): `concurrency`
// beside `checkConcurrency`, written when the lock is taken and again at each change of foedrum.jsonc
// serve follows, so `foedrum status` names the counts serve runs with now. Two locks in one process
// stand for two Foedrum processes, as in driver-lock-check-concurrency.test.ts.

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  type DriverLock,
  type DriverLockOptions,
  driverConcurrency,
  driverRecordedCap,
  lockDriver,
} from '../../src/engine/driver-lock.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const startedAt = '2026-10-16T12:00:00.000Z';
const cellar: DriverLockOptions = {
  brewery: 'acme/brewery',
  owner: 'cellar',
  pid: 4242,
  now: () => new Date(startedAt),
  waitMs: 0,
};

describe('the counts in a driver holder file (#1758)', () => {
  let dir: TempDir;
  let workRoot: string;
  let locks: DriverLock[];
  const lock = (options: DriverLockOptions): DriverLock => {
    const taken = lockDriver(workRoot, options);
    locks.push(taken);
    return taken;
  };
  const holderFile = (owner = 'cellar'): string =>
    join(workRoot, 'drivers', `${owner}.holder.json`);
  const holder = (): unknown => JSON.parse(readFileSync(holderFile(), 'utf8'));

  beforeEach(() => {
    dir = makeTempDir('driver-lock-record');
    workRoot = join(dir.path, 'work');
    locks = [];
  });
  afterEach(() => {
    for (const taken of locks) taken.release();
    dir.remove();
  });

  it('records the concurrency it is given when the lock is taken, beside the cap', () => {
    lock({ ...cellar, concurrency: 2, checkConcurrency: 4 });
    assert.deepStrictEqual(holder(), {
      pid: 4242,
      startedAt,
      concurrency: 2,
      checkConcurrency: 4,
    });
  });

  it('replaces the counts in the holder file when it records others, keeping the process and its start', () => {
    const taken = lock({ ...cellar, concurrency: 2, checkConcurrency: 4 });
    taken.record({ concurrency: 3, checkConcurrency: 1 });
    assert.deepStrictEqual(holder(), {
      pid: 4242,
      startedAt,
      concurrency: 3,
      checkConcurrency: 1,
    });
  });

  it('drops the cap from the holder file when the counts it records name none', () => {
    const taken = lock({ ...cellar, concurrency: 2, checkConcurrency: 4 });
    taken.record({ concurrency: 2 });
    assert.deepStrictEqual(holder(), { pid: 4242, startedAt, concurrency: 2 });
  });

  it('reads the concurrency the driver that runs recorded last', () => {
    const taken = lock({ ...cellar, concurrency: 2 });
    assert.equal(driverConcurrency(workRoot, 'cellar'), 2);
    taken.record({ concurrency: 5 });
    assert.equal(driverConcurrency(workRoot, 'cellar'), 5);
  });

  it('reads the cap the driver recorded last, none for a cap it dropped', () => {
    const taken = lock({ ...cellar, concurrency: 2, checkConcurrency: 4 });
    assert.equal(driverRecordedCap(workRoot, 'cellar'), 4);
    taken.record({ concurrency: 2, checkConcurrency: 1 });
    assert.equal(driverRecordedCap(workRoot, 'cellar'), 1);
    taken.record({ concurrency: 2 });
    assert.equal(driverRecordedCap(workRoot, 'cellar'), 'none');
  });

  it('reads no concurrency from a driver that recorded none, as a session of foedrum brew does', () => {
    lock({ ...cellar, owner: 'session-7', pid: 5151 });
    assert.equal(driverConcurrency(workRoot, 'session-7'), undefined);
  });

  it('reads no concurrency once the driver stopped, though its holder file stays', () => {
    const taken = lock({ ...cellar, concurrency: 2 });
    taken.release();
    writeFileSync(holderFile(), `${JSON.stringify({ pid: 4242, startedAt, concurrency: 2 })}\n`);
    assert.equal(driverConcurrency(workRoot, 'cellar'), undefined);
  });

  it('writes nothing once released: it does not bring back the holder file it removed', () => {
    const taken = lock({ ...cellar, concurrency: 2 });
    taken.release();
    taken.record({ concurrency: 3 });
    assert.throws(() => readFileSync(holderFile(), 'utf8'), { code: 'ENOENT' });
  });

  it("leaves the holder file of a serve of another process as it is: a restarted serve's counts are its own", () => {
    const old = lock({ ...cellar, concurrency: 2 });
    const restarted = `${JSON.stringify({ pid: 5151, startedAt, concurrency: 4 })}\n`;
    writeFileSync(holderFile(), restarted);
    old.record({ concurrency: 3 });
    assert.equal(readFileSync(holderFile(), 'utf8'), restarted);
  });
});
