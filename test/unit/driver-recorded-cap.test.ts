// What the holder file of a running driver records of its cap (#1753), for `foedrum status`: the
// cap, `none` for a driver that ran with no cap, nothing for a driver that does not run, and a
// refusal for a file that is there and does not read. Real files; two locks in one process stand for
// two Foedrum processes, as in driver-lock-check-concurrency.test.ts.

import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  type DriverLock,
  type DriverLockOptions,
  driverRecordedCap,
  lockDriver,
} from '../../src/engine/driver-lock.ts';
import { makeTempDir, type TempDir } from '../helpers/temp-dir.ts';

const cellar: DriverLockOptions = {
  brewery: 'acme/brewery',
  owner: 'cellar',
  pid: 4242,
  now: () => new Date('2026-10-16T12:00:00.000Z'),
  waitMs: 0,
};

describe('driverRecordedCap', () => {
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

  beforeEach(() => {
    dir = makeTempDir('driver-recorded-cap');
    workRoot = join(dir.path, 'work');
    locks = [];
  });
  afterEach(() => {
    for (const taken of locks) taken.release();
    dir.remove();
  });

  it('is the cap of the driver that runs, for the owner it is asked for', () => {
    lock({ ...cellar, checkConcurrency: 4 });
    lock({ ...cellar, owner: 'session-7', pid: 5151, checkConcurrency: 2 });
    assert.equal(driverRecordedCap(workRoot, 'cellar'), 4);
    assert.equal(driverRecordedCap(workRoot, 'session-7'), 2);
  });

  it('is none for a driver that runs with no cap, which is no driver that does not run', () => {
    lock(cellar);
    assert.equal(driverRecordedCap(workRoot, 'cellar'), 'none');
    assert.equal(driverRecordedCap(workRoot, 'session-7'), undefined);
  });

  it('is undefined for a driver that stopped, though its holder file stays', () => {
    lock({ ...cellar, checkConcurrency: 4 }).release();
    writeFileSync(
      holderFile(),
      JSON.stringify({ pid: 4242, startedAt: 'then', checkConcurrency: 4 }),
    );
    assert.equal(driverRecordedCap(workRoot, 'cellar'), undefined);
  });

  it('is undefined for a driver that runs and has no holder file yet', () => {
    lock({ ...cellar, checkConcurrency: 4 });
    rmSync(holderFile());
    assert.equal(driverRecordedCap(workRoot, 'cellar'), undefined);
  });

  it('refuses a holder file of a running driver that is empty, as a restarting serve leaves it while it writes', () => {
    lock({ ...cellar, checkConcurrency: 4 });
    writeFileSync(holderFile(), '');
    assert.throws(() => driverRecordedCap(workRoot, 'cellar'), {
      message: new RegExp(`${holderFile().replaceAll('\\', '\\\\')} does not read`),
    });
  });

  it('refuses a holder file of a running driver whose cap is no number', () => {
    lock({ ...cellar, checkConcurrency: 4 });
    writeFileSync(holderFile(), '{"pid":4242,"startedAt":"then","checkConcurrency":"four"}');
    assert.throws(() => driverRecordedCap(workRoot, 'cellar'), /does not read/);
  });

  it('refuses a holder file of a running driver that cannot be read for another reason than being missing', () => {
    lock({ ...cellar, checkConcurrency: 4 });
    rmSync(holderFile());
    mkdirSync(holderFile());
    assert.throws(() => driverRecordedCap(workRoot, 'cellar'), { code: 'EISDIR' });
  });
});
